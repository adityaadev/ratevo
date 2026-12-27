import express from 'express'
import { supabase } from '../config/supabase.js'
import { createBusinessSchema, updateBusinessSchema } from '../utils/validation.js'
import { generateUniqueSlug } from '../utils/slug.js'
import { buildReviewLink } from '../utils/googleReviewLink.js'
import { trialDeadline, ENTITLEMENT_COLUMNS, accessDecision, ownerAccessDenied } from '../services/entitlements.js'

const router = express.Router()

router.post('/', async (req, res, next) => {
  try {
    const data = createBusinessSchema.parse(req.body)
    const userId = req.user.id
    
    const slug = await generateUniqueSlug(data.name)
    
    let googleReviewUrl = data.google_review_url
    try {
      googleReviewUrl = await buildReviewLink(data.google_review_url)
    } catch (err) {
      return res.status(400).json({ message: err.message })
    }
    
    const createdAt = new Date()
    const trialEndsAt = trialDeadline(createdAt)

    const { data: business, error } = await supabase()
      .from('businesses')
      .insert({
        owner_id: userId,
        name: data.name,
        category: data.category,
        address: data.address,
        phone: data.phone,
        google_review_url: googleReviewUrl,
        slug,
        subscription_status: 'trial',
        created_at: createdAt.toISOString(),
        trial_ends_at: trialEndsAt,
        trial_used: true,
      })
      .select()
      .single()
    
    if (error) {
      throw error
    }

    res.status(201).json(business)
  } catch (err) {
    next(err)
  }
})

router.get('/', async (req, res, next) => {
  try {
    const userId = req.user.id
    
    const { data, error } = await supabase()
      .from('businesses')
      .select('*')
      .eq('owner_id', userId)
      .order('created_at', { ascending: false })
    
    if (error) {
      throw error
    }
    
    res.json(data)
  } catch (err) {
    next(err)
  }
})

router.get('/:id', async (req, res, next) => {
  try {
    const userId = req.user.id
    const { id } = req.params
    
    const { data, error } = await supabase()
      .from('businesses')
      .select('*')
      .eq('id', id)
      .eq('owner_id', userId)
      .single()
    
    if (error) {
      if (error.code === 'PGRST116') {
        return res.status(404).json({ message: 'Business not found' })
      }
      throw error
    }
    
    res.json(data)
  } catch (err) {
    next(err)
  }
})

router.put('/:id', async (req, res, next) => {
  try {
    const userId = req.user.id
    const { id } = req.params
    const data = updateBusinessSchema.parse(req.body)
    
    let googleReviewUrl = data.google_review_url
    if (googleReviewUrl !== undefined) {
      try {
        googleReviewUrl = await buildReviewLink(googleReviewUrl)
      } catch (err) {
        return res.status(400).json({ message: err.message })
      }
    }
    
    const updateData = { ...data }
    if (googleReviewUrl !== undefined) {
      updateData.google_review_url = googleReviewUrl
    }
    
    const { data: business, error } = await supabase()
      .from('businesses')
      .update(updateData)
      .eq('id', id)
      .eq('owner_id', userId)
      .select()
      .single()
    
    if (error) {
      if (error.code === 'PGRST116') {
        return res.status(404).json({ message: 'Business not found' })
      }
      throw error
    }
    
    res.json(business)
  } catch (err) {
    next(err)
  }
})

router.get('/:id/qr', async (req, res, next) => {
  try {
    const userId = req.user.id
    const { id } = req.params
    
    const { data, error } = await supabase()
      .from('businesses')
      .select('slug,'+ENTITLEMENT_COLUMNS)
      .eq('id', id)
      .eq('owner_id', userId)
      .single()
    
    if (error) {
      if (error.code === 'PGRST116') {
        return res.status(404).json({ message: 'Business not found' })
      }
      throw error
    }
    
    if (!(await accessDecision(supabase(),data)).allowed) return ownerAccessDenied(res)
    const baseUrl = new URL(process.env.CLIENT_URL.split(',')[0].trim()).origin
    const qrUrl = new URL('/r/'+encodeURIComponent(data.slug),baseUrl).href
    
    res.json({ url: qrUrl, slug: data.slug })
  } catch (err) {
    next(err)
  }
})

export default router