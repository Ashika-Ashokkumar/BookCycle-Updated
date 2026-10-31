const { createClient } = require('@supabase/supabase-js');
const baseSupabase = require('../config/supabase');
const { resolveCaller } = require('../middleware/auth');

/**
 * Returns a user-scoped Supabase client when an Authorization header is provided,
 * allowing PostgreSQL Row Level Security (RLS) to evaluate auth.uid() naturally.
 * Falls back to the singleton base client for unauthenticated read operations.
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
 * Format database request row to frontend-compatible object.
 * Seamlessly handles both flat SQL rows and Supabase embedded relations.
 */
function formatRequest(row) {
  if (!row) return null;
  const mat = row.material || {};
  const reqUser = row.requester || {};
  const ownUser = row.owner || {};

  const ownerName = row.owner_name || ownUser.full_name || 'Academic Scholar';
  const ownerEmail = row.owner_email || ownUser.email || '';
  const ownerRole = row.owner_role || ownUser.role || 'Student';
  const ownerCity = row.owner_city || ownUser.city || '';
  const ownerArea = row.owner_area || ownUser.area || '';

  const requesterName = row.requester_name || reqUser.full_name || 'Community Member';
  const requesterEmail = row.requester_email || reqUser.email || '';
  const requesterRole = row.requester_role || reqUser.role || 'Student';
  const requesterCity = row.requester_city || reqUser.city || '';
  const requesterArea = row.requester_area || reqUser.area || '';
  const requesterPhone = row.requester_phone !== undefined ? row.requester_phone : (reqUser.phone || null);

  const materialTitle = row.material_title || mat.title || 'Educational Material';
  const materialPurpose = row.material_purpose || mat.purpose || 'Reuse';
  const materialCategory = row.material_category || mat.category || 'Study Notes';
  const materialCondition = row.material_condition || mat.material_condition || 'Good';
  const materialQuantity = String(row.material_quantity || mat.quantity || '1');
  const materialSubject = row.material_subject || mat.subject || 'General Studies';
  const materialCity = row.material_city || mat.city || ownerCity || '';
  const materialArea = row.material_area || mat.area || ownerArea || '';
  const materialDescription = row.material_description || mat.description || '';

  return {
    id: row.id,
    code: 'REQ-' + row.id,
    materialId: row.material_id,
    materialCode: 'MAT-' + row.material_id,
    title: materialTitle,
    purpose: materialPurpose,
    category: materialCategory,
    condition: materialCondition,
    quantity: materialQuantity,
    subject: materialSubject,
    city: materialCity,
    area: materialArea,
    description: materialDescription,
    image: '',
    owner: {
      id: row.owner_id || ownUser.id,
      name: ownerName,
      fullName: ownerName,
      email: ownerEmail,
      role: ownerRole,
      city: ownerCity,
      area: ownerArea
    },
    requester: {
      id: row.requester_id || reqUser.id,
      name: requesterName,
      fullName: requesterName,
      email: requesterEmail,
      role: requesterRole,
      city: requesterCity,
      area: requesterArea,
      phone: requesterPhone
    },
    reason: row.reason,
    handover: row.handover_method,
    status: row.status || 'pending',
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString()
  };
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

    if (userByEmail) {
      if (!userByEmail.supabase_uid && callerUid) {
        await client
          .from('users')
          .update({ supabase_uid: callerUid })
          .eq('id', userByEmail.id);
        userByEmail.supabase_uid = callerUid;
      }
      return userByEmail;
    }

    // Auto-create user record in public.users if not yet present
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
 * List requests
 * @route GET /api/requests
 */
const getRequests = async (req, res) => {
  try {
    const { requesterEmail, ownerEmail, materialId, status } = req.query;
    const client = getSupabaseClient(req);

    let query = client
      .from('material_requests')
      .select('*, material:materials!material_id(*), requester:users!requester_id(id, full_name, email, role, city, area, phone), owner:users!owner_id(id, full_name, email, role, city, area)')
      .order('created_at', { ascending: false });

    if (requesterEmail) {
      const trimmedReq = requesterEmail.trim().toLowerCase();
      const { data: reqUser } = await client
        .from('users')
        .select('id')
        .eq('email', trimmedReq)
        .maybeSingle();

      if (reqUser) {
        query = query.eq('requester_id', reqUser.id);
      } else {
        return res.status(200).json({ success: true, count: 0, requests: [] });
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
        return res.status(200).json({ success: true, count: 0, requests: [] });
      }
    }

    if (materialId) {
      const numMatId = Number(String(materialId).replace(/^MAT-/i, ''));
      if (!isNaN(numMatId) && numMatId > 0) {
        query = query.eq('material_id', numMatId);
      }
    }

    if (status && status.toLowerCase() !== 'all') {
      query = query.eq('status', status.toLowerCase());
    }

    const { data: rows, error } = await query;

    if (error) {
      console.error('getRequests query error:', error.message);
      return res.status(500).json({ success: false, message: 'Server error retrieving requests.' });
    }

    const requests = (rows || []).map(formatRequest);

    return res.status(200).json({
      success: true,
      count: requests.length,
      requests
    });
  } catch (err) {
    console.error('getRequests error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error retrieving requests.' });
  }
};

/**
 * Create a material request
 * @route POST /api/requests
 */
const createRequest = async (req, res) => {
  try {
    const caller = await resolveCaller(req);
    if (caller.error) {
      return res.status(caller.statusCode || 401).json({ success: false, message: caller.error });
    }

    const { materialId, reason, handover } = req.body;

    if (!materialId || !reason || !handover) {
      return res.status(400).json({
        success: false,
        message: 'Please provide materialId, reason, and handover method.'
      });
    }

    const numMatId = Number(String(materialId).replace(/^MAT-/i, ''));
    if (isNaN(numMatId) || numMatId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid material ID.' });
    }

    const client = getSupabaseClient(req);

    // Fetch material and verify availability
    const { data: material, error: matErr } = await client
      .from('materials')
      .select('id, user_id, title, status, requests_count')
      .eq('id', numMatId)
      .maybeSingle();

    if (matErr) {
      console.error('createRequest material lookup error:', matErr.message);
      return res.status(500).json({ success: false, message: 'Server error creating request.' });
    }

    if (!material) {
      return res.status(404).json({ success: false, message: 'Material not found.' });
    }

    if (material.status === 'Completed' || material.status === 'De-listed') {
      return res.status(400).json({
        success: false,
        message: `This material is currently ${material.status} and cannot be requested.`
      });
    }

    // Resolve requester strictly from verified token
    const requester = await resolveUser(client, caller.email, caller.userId);
    if (!requester) {
      return res.status(401).json({ success: false, message: 'Valid requester identification required.' });
    }

    // Check ownership rule
    if (material.user_id === requester.id) {
      return res.status(400).json({
        success: false,
        message: 'You cannot request your own listed material.'
      });
    }

    // Check for existing active request by this requester for this material
    const { data: existingActive, error: activeErr } = await client
      .from('material_requests')
      .select('id, status')
      .eq('material_id', numMatId)
      .eq('requester_id', requester.id)
      .in('status', ['pending', 'accepted']);

    if (activeErr) {
      console.error('createRequest active check error:', activeErr.message);
      return res.status(500).json({ success: false, message: 'Server error creating request.' });
    }

    if (existingActive && existingActive.length > 0) {
      return res.status(409).json({
        success: false,
        message: 'You already have an active request for this material.'
      });
    }

    // Insert request into material_requests
    const { data: createdReq, error: insertErr } = await client
      .from('material_requests')
      .insert({
        material_id: numMatId,
        requester_id: requester.id,
        owner_id: material.user_id,
        reason: reason.trim(),
        handover_method: handover.trim(),
        status: 'pending'
      })
      .select()
      .single();

    if (insertErr || !createdReq) {
      console.error('createRequest insert error:', insertErr ? insertErr.message : 'Unknown error');
      return res.status(400).json({ success: false, message: insertErr?.message || 'Server error creating request.' });
    }

    const newRequestId = createdReq.id;

    // Send notification to owner in notifications table
    try {
      await client
        .from('notifications')
        .insert({
          user_id: material.user_id,
          type: 'new_request',
          title: `New request for ${material.title}`,
          message: `${requester.full_name} submitted a request for your listing "${material.title}".`,
          related_request_id: newRequestId,
          is_read: false
        });
    } catch (notifErr) {
      console.warn('Could not insert notification via client RLS:', notifErr.message);
    }

    // Fetch and return complete request object with joins
    const { data: fullReq, error: fetchFullErr } = await client
      .from('material_requests')
      .select('*, material:materials!material_id(*), requester:users!requester_id(id, full_name, email, role, city, area, phone), owner:users!owner_id(id, full_name, email, role, city, area)')
      .eq('id', newRequestId)
      .single();

    if (fetchFullErr || !fullReq) {
      return res.status(201).json({
        success: true,
        message: 'Request submitted successfully.',
        request: formatRequest({
          ...createdReq,
          material_title: material.title,
          requester_name: requester.full_name,
          requester_email: requester.email
        })
      });
    }

    return res.status(201).json({
      success: true,
      message: 'Request submitted successfully.',
      request: formatRequest(fullReq)
    });
  } catch (err) {
    console.error('createRequest error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error creating request.' });
  }
};

/**
 * Update request status (accept, reject, complete, cancel)
 * @route PATCH /api/requests/:id/status
 */
const updateRequestStatus = async (req, res) => {
  try {
    const rawId = req.params.id;
    const numericId = Number(String(rawId).replace(/^REQ-/i, ''));

    if (isNaN(numericId) || numericId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid request ID.' });
    }

    const { status } = req.body;

    const validStatuses = ['pending', 'accepted', 'rejected', 'completed', 'cancelled'];
    if (!status || !validStatuses.includes(status.toLowerCase())) {
      return res.status(400).json({
        success: false,
        message: 'Invalid status. Allowed: ' + validStatuses.join(', ')
      });
    }

    const newStatus = status.toLowerCase();
    const client = getSupabaseClient(req);

    // Fetch existing request with embedded relations
    const { data: currentReq, error: fetchErr } = await client
      .from('material_requests')
      .select('*, material:materials!material_id(id, title, user_id, status), owner:users!owner_id(id, email), requester:users!requester_id(id, email)')
      .eq('id', numericId)
      .maybeSingle();

    if (fetchErr) {
      console.error('updateRequestStatus fetch error:', fetchErr.message);
      return res.status(500).json({ success: false, message: 'Server error updating request status.' });
    }

    if (!currentReq) {
      return res.status(404).json({ success: false, message: 'Request not found.' });
    }

    // Authenticate caller
    const caller = await resolveCaller(req);
    if (caller.error) {
      return res.status(caller.statusCode || 401).json({ success: false, message: caller.error });
    }

    const callerEmail = caller.email.toLowerCase();
    const ownerEmail = (currentReq.owner?.email || '').toLowerCase();
    const requesterEmail = (currentReq.requester?.email || '').toLowerCase();

    const matTitle = currentReq.material?.title || 'Educational Material';

    // Enforce role-based state transitions
    if (newStatus === 'accepted' || newStatus === 'rejected') {
      if (callerEmail !== ownerEmail) {
        return res.status(403).json({ success: false, message: 'Only the material owner can accept or reject requests.' });
      }

      const { error: updateErr } = await client
        .from('material_requests')
        .update({ status: newStatus })
        .eq('id', numericId);

      if (updateErr) {
        console.error('updateRequestStatus update error:', updateErr.message);
        return res.status(400).json({ success: false, message: updateErr.message || 'Server error updating request status.' });
      }

      if (newStatus === 'accepted') {
        // Notify requester
        try {
          await client
            .from('notifications')
            .insert({
              user_id: currentReq.requester_id,
              type: 'request_accepted',
              title: `Your request for ${matTitle} was accepted!`,
              message: `The listing owner accepted your request. Handover method: ${currentReq.handover_method}.`,
              related_request_id: numericId,
              is_read: false
            });
        } catch (notifErr) {
          console.warn('Could not insert accepted notification:', notifErr.message);
        }
      }
    } else if (newStatus === 'completed') {
      if (callerEmail !== ownerEmail && callerEmail !== requesterEmail) {
        return res.status(403).json({
          success: false,
          message: 'Unauthorized. Only the material owner or requester can complete this request.'
        });
      }

      const { error: updateErr } = await client
        .from('material_requests')
        .update({ status: newStatus })
        .eq('id', numericId);

      if (updateErr) {
        console.error('updateRequestStatus update error:', updateErr.message);
        return res.status(400).json({ success: false, message: updateErr.message || 'Server error updating request status.' });
      }
    } else if (newStatus === 'cancelled') {
      if (callerEmail !== ownerEmail && callerEmail !== requesterEmail) {
        return res.status(403).json({ success: false, message: 'Unauthorized to cancel this request.' });
      }

      const { error: updateErr } = await client
        .from('material_requests')
        .update({ status: newStatus })
        .eq('id', numericId);

      if (updateErr) {
        console.error('updateRequestStatus update error:', updateErr.message);
        return res.status(400).json({ success: false, message: updateErr.message || 'Server error updating request status.' });
      }
    }

    return res.status(200).json({
      success: true,
      message: `Request status updated to ${newStatus}.`,
      status: newStatus
    });
  } catch (err) {
    console.error('updateRequestStatus error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error updating request status.' });
  }
};

module.exports = {
  getRequests,
  createRequest,
  updateRequestStatus
};
