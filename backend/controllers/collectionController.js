const { createClient } = require('@supabase/supabase-js');
const baseSupabase = require('../config/supabase');
const { resolveCaller } = require('../middleware/auth');

/**
 * Returns a user-scoped Supabase client when an Authorization header is provided,
 * allowing PostgreSQL Row Level Security (RLS) to evaluate auth.uid() naturally.
 * Falls back to the singleton base client for unauthenticated operations.
 *
 * @param {import('express').Request} [req]
 * @returns {import('@supabase/supabase-js').SupabaseClient}
 */
function getSupabaseClient(req) {
  const authHeader = req && req.headers ? req.headers.authorization : null;
  const normalize = baseSupabase.normalizeSupabaseUrl;
  const supabaseUrl = normalize ? normalize(process.env.SUPABASE_URL) : (process.env.SUPABASE_URL || '').trim();
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY ? process.env.SUPABASE_ANON_KEY.trim() : null;

  if (authHeader && authHeader.startsWith('Bearer ') && supabaseUrl && supabaseAnonKey) {
    const token = authHeader.substring(7).trim();
    const jwt = require('jsonwebtoken');
    const decoded = jwt.decode(token);
    const isSupabaseToken = decoded && (decoded.aud === 'authenticated' || (decoded.iss && decoded.iss.includes('supabase')));

    if (isSupabaseToken) {
      return createClient(supabaseUrl, supabaseAnonKey, {
        global: {
          headers: {
            Authorization: authHeader
          }
        },
        auth: {
          autoRefreshToken: false,
          persistSession: false
        }
      });
    }
  }

  return baseSupabase;
}

/**
 * Format database collection row to frontend-compatible object.
 * Seamlessly handles both flat SQL rows and Supabase embedded relations.
 */
function formatCollection(row) {
  if (!row) return null;
  const mat = row.material || {};
  const rec = row.recycler || {};
  const own = row.owner || {};

  return {
    id: row.id,
    code: 'creq_' + row.id,
    materialId: row.material_id,
    materialTitle: row.material_title || mat.title || 'Recyclable Educational Material',
    materialCategory: row.material_category || mat.category || 'Loose Papers',
    materialQuantity: String(row.material_quantity || mat.quantity || '1'),
    materialCondition: row.material_condition || mat.material_condition || 'Recyclable',
    materialPurpose: 'Recycle',
    materialCity: row.material_city || mat.city || '',
    recycler: {
      id: row.recycler_id || rec.id,
      bizName: row.recycler_name || rec.business_name || 'Cauvery Paper Reclamation & Print',
      contactPerson: row.recycler_contact || rec.contact_person || 'Sundaram K.',
      mobileNumber: row.recycler_phone || rec.phone || '',
      email: row.recycler_email || rec.email || '',
      businessType: row.recycler_type || rec.business_type || 'Paper Recycling',
      city: row.recycler_city || rec.city || 'Madurai',
      area: row.recycler_area || rec.area || 'Simmakkal',
      address: row.recycler_address || rec.address || ''
    },
    materialOwner: {
      id: row.owner_id || own.id,
      name: row.owner_name || own.full_name || 'Listing Owner',
      fullName: row.owner_name || own.full_name || 'Listing Owner',
      email: row.owner_email || own.email || '',
      role: row.owner_role || own.role || 'Student',
      city: row.owner_city || own.city || '',
      area: row.owner_area || own.area || ''
    },
    scheduledDate: row.scheduled_date ? new Date(row.scheduled_date).toISOString().slice(0, 10) : null,
    scheduledTime: row.scheduled_time || null,
    completedAt: row.completed_at ? new Date(row.completed_at).toISOString() : null,
    status: row.status || 'Pending',
    initiatedBy: 'owner',
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString()
  };
}

/**
 * Helper to resolve an approved recycler in public.recyclers
 */
async function resolveRecycler(client, email, bizName) {
  const trimmedEmail = (email || '').trim().toLowerCase();
  if (trimmedEmail) {
    const { data: recByEmail } = await client
      .from('recyclers')
      .select('id, business_name, contact_person, phone, email, business_type, city, area, address, status')
      .eq('email', trimmedEmail)
      .maybeSingle();

    if (recByEmail) return recByEmail;
  }

  if (bizName && bizName.trim()) {
    const { data: recByName } = await client
      .from('recyclers')
      .select('id, business_name, contact_person, phone, email, business_type, city, area, address, status')
      .ilike('business_name', bizName.trim())
      .maybeSingle();

    if (recByName) return recByName;
  }

  // Fallback: pick any approved recycler if available
  const { data: anyRecycler } = await client
    .from('recyclers')
    .select('id, business_name, contact_person, phone, email, business_type, city, area, address, status')
    .eq('status', 'Approved')
    .limit(1)
    .maybeSingle();

  if (anyRecycler) return anyRecycler;

  return null;
}

/**
 * Helper to resolve user in Supabase public.users by email or caller UID
 */
async function resolveUser(client, email, callerUid) {
  if (!email && !callerUid) return null;
  const trimmed = email ? email.trim().toLowerCase() : null;

  if (callerUid) {
    const { data: userByUid } = await client
      .from('users')
      .select('id, full_name, email, role, city, area, phone, supabase_uid')
      .eq('supabase_uid', callerUid)
      .maybeSingle();

    if (userByUid) return userByUid;
  }

  if (trimmed) {
    const { data: userByEmail } = await client
      .from('users')
      .select('id, full_name, email, role, city, area, phone, supabase_uid')
      .eq('email', trimmed)
      .maybeSingle();

    if (userByEmail) return userByEmail;

    // Auto-create user record in public.users if not present
    const { data: created, error } = await client
      .from('users')
      .insert({
        supabase_uid: callerUid || null,
        full_name: trimmed.split('@')[0],
        email: trimmed,
        password_hash: 'supabase_managed',
        role: 'Student',
        city: 'Madurai',
        area: 'General',
        status: 'Active'
      })
      .select('id, full_name, email, role, city, area, phone, supabase_uid')
      .single();

    if (!error && created) {
      return created;
    }
  }

  return null;
}

/**
 * List collection requests
 * @route GET /api/collections
 */
const getCollections = async (req, res) => {
  try {
    const { recyclerEmail, ownerEmail, status } = req.query;
    const client = getSupabaseClient(req);

    let query = client
      .from('collection_requests')
      .select('*, material:materials!material_id(*), recycler:recyclers!recycler_id(*), owner:users!owner_id(*)')
      .order('created_at', { ascending: false });

    if (recyclerEmail) {
      const trimmedRec = recyclerEmail.trim().toLowerCase();
      const { data: recUser } = await client
        .from('recyclers')
        .select('id')
        .eq('email', trimmedRec)
        .maybeSingle();

      if (recUser) {
        query = query.eq('recycler_id', recUser.id);
      } else {
        return res.status(200).json({ success: true, count: 0, collections: [] });
      }
    }

    if (ownerEmail) {
      const trimmedOwn = ownerEmail.trim().toLowerCase();
      const { data: ownUser } = await client
        .from('users')
        .select('id')
        .eq('email', trimmedOwn)
        .maybeSingle();

      if (ownUser) {
        query = query.eq('owner_id', ownUser.id);
      } else {
        return res.status(200).json({ success: true, count: 0, collections: [] });
      }
    }

    if (status && status.toLowerCase() !== 'all') {
      query = query.eq('status', status);
    }

    const { data: rows, error } = await query;

    if (error) {
      console.error('getCollections query error:', error.message);
      return res.status(500).json({ success: false, message: 'Server error retrieving collections.' });
    }

    const collections = (rows || []).map(formatCollection);

    return res.status(200).json({
      success: true,
      count: collections.length,
      collections
    });
  } catch (err) {
    console.error('getCollections error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error retrieving collections.' });
  }
};

/**
 * Create a collection request
 * @route POST /api/collections
 */
const createCollection = async (req, res) => {
  try {
    const caller = await resolveCaller(req);
    if (caller.error) {
      return res.status(caller.statusCode || 401).json({ success: false, message: caller.error });
    }

    const { materialId, recyclerEmail, recyclerName, scheduledDate, scheduledTime } = req.body;

    if (!materialId) {
      return res.status(400).json({
        success: false,
        message: 'Please provide materialId.'
      });
    }

    const numMatId = Number(String(materialId).replace(/^MAT-/i, ''));
    if (isNaN(numMatId) || numMatId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid material ID.' });
    }

    const client = getSupabaseClient(req);

    // Verify material exists and check availability
    const { data: material, error: matErr } = await client
      .from('materials')
      .select('id, user_id, title, purpose, category, quantity, material_condition, city, status')
      .eq('id', numMatId)
      .maybeSingle();

    if (matErr) {
      console.error('createCollection material error:', matErr.message);
      return res.status(500).json({ success: false, message: 'Server error creating collection request.' });
    }

    if (!material) {
      return res.status(404).json({ success: false, message: 'Material not found.' });
    }

    if (material.status === 'Completed' || material.status === 'De-listed') {
      return res.status(400).json({
        success: false,
        message: `This material is currently ${material.status} and cannot be scheduled for collection.`
      });
    }

    // Resolve owner strictly from verified caller token
    const owner = await resolveUser(client, caller.email, caller.userId);
    if (!owner) {
      return res.status(401).json({ success: false, message: 'Valid owner identification required.' });
    }

    // Ownership check: only the listing owner can request collection
    if (material.user_id !== owner.id) {
      return res.status(403).json({
        success: false,
        message: 'Unauthorized. You can only request collection for your own listed material.'
      });
    }

    // Resolve recycler partner
    const recycler = await resolveRecycler(client, recyclerEmail, recyclerName);
    if (!recycler) {
      return res.status(404).json({
        success: false,
        message: 'No registered recycler partner found. Please select an approved recycler partner.'
      });
    }

    // Insert collection request under RLS
    const { data: createdReq, error: insertErr } = await client
      .from('collection_requests')
      .insert({
        material_id: numMatId,
        recycler_id: recycler.id,
        owner_id: owner.id,
        scheduled_date: scheduledDate ? new Date(scheduledDate).toISOString().slice(0, 10) : null,
        scheduled_time: scheduledTime ? String(scheduledTime).trim() : null,
        status: 'Pending'
      })
      .select()
      .single();

    if (insertErr || !createdReq) {
      console.error('createCollection insert error:', insertErr ? insertErr.message : 'Unknown error');
      return res.status(500).json({ success: false, message: 'Server error creating collection request.' });
    }

    const newId = createdReq.id;

    // Fetch complete object with joined relations
    const { data: fullReq, error: fetchFullErr } = await client
      .from('collection_requests')
      .select('*, material:materials!material_id(*), recycler:recyclers!recycler_id(*), owner:users!owner_id(*)')
      .eq('id', newId)
      .single();

    if (fetchFullErr || !fullReq) {
      return res.status(201).json({
        success: true,
        message: 'Collection request sent to recycler.',
        collection: formatCollection({
          ...createdReq,
          material_title: material.title,
          material_category: material.category,
          material_quantity: material.quantity,
          material_condition: material.material_condition,
          material_city: material.city,
          recycler_name: recycler.business_name,
          recycler_contact: recycler.contact_person,
          recycler_phone: recycler.phone,
          recycler_email: recycler.email,
          owner_name: owner.full_name,
          owner_email: owner.email
        })
      });
    }

    return res.status(201).json({
      success: true,
      message: 'Collection request sent to recycler.',
      collection: formatCollection(fullReq)
    });
  } catch (err) {
    console.error('createCollection error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error creating collection request.' });
  }
};

/**
 * Update collection request status
 * @route PATCH /api/collections/:id/status
 */
const updateCollectionStatus = async (req, res) => {
  try {
    const rawId = req.params.id;
    const numericId = Number(String(rawId).replace(/^creq_/i, ''));

    if (isNaN(numericId) || numericId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid collection request ID.' });
    }

    const { status } = req.body;

    const validStatuses = ['Pending', 'Accepted', 'Scheduled', 'Completed', 'Rejected', 'Cancelled'];
    if (!status || !validStatuses.includes(status)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid status. Allowed: ' + validStatuses.join(', ')
      });
    }

    const client = getSupabaseClient(req);

    // Fetch existing request with embedded relations
    const { data: currentReq, error: fetchErr } = await client
      .from('collection_requests')
      .select('*, owner:users!owner_id(id, email), recycler:recyclers!recycler_id(id, email)')
      .eq('id', numericId)
      .maybeSingle();

    if (fetchErr) {
      console.error('updateCollectionStatus fetch error:', fetchErr.message);
      return res.status(500).json({ success: false, message: 'Server error updating collection status.' });
    }

    if (!currentReq) {
      return res.status(404).json({ success: false, message: 'Collection request not found.' });
    }

    // Authenticate caller: only participating owner or recycler allowed
    const caller = await resolveCaller(req);
    if (caller.error) {
      return res.status(caller.statusCode || 401).json({ success: false, message: caller.error });
    }

    const callerEmail = caller.email.toLowerCase();
    const ownerEmail = (currentReq.owner?.email || '').toLowerCase();
    const recyclerEmail = (currentReq.recycler?.email || '').toLowerCase();

    if (callerEmail !== ownerEmail && callerEmail !== recyclerEmail) {
      return res.status(403).json({
        success: false,
        message: 'Unauthorized. Only the participating owner or recycler can update this collection request.'
      });
    }

    const { error: updateErr } = await client
      .from('collection_requests')
      .update({ status })
      .eq('id', numericId);

    if (updateErr) {
      console.error('updateCollectionStatus update error:', updateErr.message);
      return res.status(400).json({ success: false, message: updateErr.message || 'Server error updating collection status.' });
    }

    return res.status(200).json({
      success: true,
      message: `Collection status updated to ${status}.`,
      status
    });
  } catch (err) {
    console.error('updateCollectionStatus error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error updating collection status.' });
  }
};

module.exports = {
  getCollections,
  createCollection,
  updateCollectionStatus
};
