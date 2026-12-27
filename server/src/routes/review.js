import express from 'express'
import { supabase } from '../config/supabase.js'
import { startReviewSchema, generateReviewSchema, trackEventSchema } from '../utils/validation.js'
import { generateReview, MAX_GENERATIONS_PER_SESSION } from '../services/aiService.js'
import { publicLimiter, aiLimiter, sessionReadLimiter } from '../middleware/rateLimiter.js'
import { canonicalGoogleReviewLink } from '../utils/googleReviewLink.js'
import { ENTITLEMENT_COLUMNS, accessDecision, enforcementActive, publicAccessDenied } from '../services/entitlements.js'
import { randomUUID } from 'node:crypto'

const router = express.Router()
// A single active generation per session prevents concurrent requests bypassing the cap
// in the current single-instance deployment; always release, including provider failure.
const activeGenerations = new Set()

function recordReviewEvent(event) {
  Promise.resolve()
    .then(() => supabase().from('review_events').insert(event))
    .then(({ error }) => {
      if (error) {
        console.warn('Failed to record review event:', { code: error.code })
      }
    })
    .catch(error => {
      console.warn('Failed to record review event:', {
        name: error.name,
        code: error.code,
      })
    })
}

router.post('/start/:businessSlug', publicLimiter, async (req, res, next) => {
  try {
    const { businessSlug } = req.params
    const data = startReviewSchema.parse(req.body)
    
    const { data: business, error: bizError } = await supabase()
      .from('businesses')
      .select('id, google_review_url,'+ENTITLEMENT_COLUMNS)
      .eq('slug', businessSlug)
      .single()
    
    if (bizError || !business) {
      return res.status(404).json({ message: 'Business not found' })
    }
    
    if (!(await accessDecision(supabase(),business,{publicReview:true})).allowed) return publicAccessDenied(res)

    const sessionId = randomUUID()
    
    const { data: session, error } = await supabase()
      .from('review_sessions')
      .insert({
        id: sessionId,
        business_id: business.id,
        rating: data.rating,
        feedback_data: data.selected_feedback || [],
        customer_text: data.customer_text || '',
        generated_review: '',
        generation_count: 0,
      })
      .select()
      .single()
    
    if (error) {
      throw error
    }
    
    recordReviewEvent({
        business_id: business.id,
        session_id: sessionId,
        event_type: 'rating_submitted',
        rating: data.rating,
        metadata: { selected_feedback: data.selected_feedback },
      })
    
    res.json({ session_id: sessionId, business_id: business.id })
  } catch (err) {
    next(err)
  }
})

router.post('/generate/:sessionId', aiLimiter, async (req, res, next) => {
  const sessionId = req.params.sessionId.toLowerCase()
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(sessionId)) return res.status(400).json({ message: 'Invalid session' })
  if (activeGenerations.has(sessionId)) return res.status(429).json({ message: 'A review generation is already in progress. Please try again shortly.' })
  activeGenerations.add(sessionId)
  try {
    const data = generateReviewSchema.parse(req.body)
    
    const { data: session, error: sessionError } = await supabase()
      .from('review_sessions')
      .select('business_id, generation_count, created_at')
      .eq('id', sessionId)
      .single()
    
    if (sessionError || !session) {
      return res.status(404).json({ message: 'Session not found' })
    }
    
    // Keep deployed activeGenerations lock and finally cleanup; public gate separately staged.
    if (await enforcementActive(supabase(),true)) {
      const {data:business,error:gateError}=await supabase().from('businesses').select(ENTITLEMENT_COLUMNS).eq('id',session.business_id).single()
      if(gateError||!business) return res.status(503).json({message:'Review assistance is temporarily unavailable.'})
      if (!(await accessDecision(supabase(),business,{publicReview:true,sessionCreatedAt:session.created_at})).allowed) return publicAccessDenied(res)
    }
    const generationCount = session.generation_count || 0
    if (generationCount >= MAX_GENERATIONS_PER_SESSION) {
      return res.status(429).json({ message: `Generation limit reached for this session (max ${MAX_GENERATIONS_PER_SESSION})` })
    }
    
    const generatedReview = await generateReview(data)
    
    const { error: updateError } = await supabase()
      .from('review_sessions')
      .update({
        rating: data.rating,
        feedback_data: data.selected_feedback || [],
        customer_text: data.customer_text || '',
        generated_review: generatedReview,
        generation_count: generationCount + 1,
      })
      .eq('id', sessionId)
    
    if (updateError) {
      throw updateError
    }
    
    recordReviewEvent({
        business_id: session.business_id,
        session_id: sessionId,
        event_type: 'review_generated',
        rating: data.rating,
        metadata: { 
          selected_feedback: data.selected_feedback,
          customer_text: data.customer_text,
        },
      })
    
    res.json({ generated_review: generatedReview })
  } catch (err) {
    next(err)
  } finally {
    activeGenerations.delete(sessionId)
  }
})

// UUID is an unguessable bearer capability for an anonymous customer's draft.
router.get('/session/:sessionId', (req, res, next) => {
  res.set('Cache-Control', 'private, no-store')
  next()
}, sessionReadLimiter, async (req, res, next) => {
  try {
    const sessionId = req.params.sessionId.toLowerCase()
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(sessionId)) return res.status(400).json({ message: 'Invalid session' })
    const { data, error } = await supabase()
      .from('review_sessions')
      .select('business_id,rating,feedback_data,customer_text,generated_review')
      .eq('id', sessionId)
      .single()
    
    if (error) {
      if (error.code === 'PGRST116') {
        return res.status(404).json({ message: 'Session not found' })
      }
      throw error
    }
    
    res.json(data)
  } catch (err) {
    next(err)
  }
})

router.get('/public/business/:businessSlug', async (req, res, next) => {
  try {
    const { businessSlug } = req.params
    
    const { data, error } = await supabase()
      .from('businesses')
      .select('id, name, category, address, google_review_url, slug,'+ENTITLEMENT_COLUMNS)
      .eq('slug', businessSlug)
      .single()
    
    if (error) {
      if (error.code === 'PGRST116') {
        return res.status(404).json({ message: 'Business not found' })
      }
      throw error
    }
    
    if(!data)return res.status(404).json({message:'Business not found'})
    const {trial_ends_at,paid_until,subscription_status,subscription_plan,trial_used,...publicData}=data
    const available=(await accessDecision(supabase(),data,{publicReview:true})).allowed
    res.json({...publicData,google_review_url:canonicalGoogleReviewLink(publicData.google_review_url),review_available:available})
  } catch (err) {
    next(err)
  }
})

router.post('/events', publicLimiter, async (req, res, next) => {
  try {
    const data = trackEventSchema.parse(req.body)
    const { data: session, error: sessionError } = await supabase()
      .from('review_sessions')
      .select('id, business_id')
      .eq('id', data.session_id)
      .eq('business_id', data.business_id)
      .single()
    if (sessionError || !session) return res.status(404).json({ message: 'Session not found' })
    // Rating and generation are written by the authoritative start/generate routes.
    // Old clients may still report these events; acknowledge without double-counting.
    if (['rating_submitted', 'review_generated'].includes(data.event_type)) return res.status(204).send()
    const { error } = await supabase()
      .from('review_events')
      .insert({
        business_id: session.business_id,
        session_id: session.id,
        event_type: data.event_type,
        metadata: data.metadata || {},
      })
    
    if (error) {
      throw error
    }
    
    res.status(204).send()
  } catch (err) {
    next(err)
  }
})

export default router