const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');
const baseSupabase = require('../config/supabase');
const { resolveCaller } = require('../middleware/auth');

/**
 * Cryptographic helpers for OTP hashing and encryption
 * Upgraded security:
 * 1. HMAC-SHA256 with dedicated server secret OTP_HMAC_SECRET to prevent offline rainbow/brute force on 6-digit OTPs
 * 2. AES-256-GCM using dedicated 32-byte OTP_ENCRYPTION_KEY, separate from JWT_SECRET
 * 3. Fails securely if keys are missing or invalid
 */
function getOtpHmacSecret() {
  const secret = process.env.OTP_HMAC_SECRET;
  if (!secret || typeof secret !== 'string' || secret.trim().length === 0) {
    throw new Error('OTP_HMAC_SECRET is missing or not configured.');
  }
  return secret.trim();
}

function getOtpEncryptionKey(customKey) {
  const keySource = customKey || process.env.OTP_ENCRYPTION_KEY;
  if (!keySource || typeof keySource !== 'string') {
    throw new Error('OTP_ENCRYPTION_KEY is missing or not configured.');
  }
  const trimmed = keySource.trim();
  // Support either 64-char hex string (32 bytes) or raw 32-byte utf-8 string
  let keyBuf;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    keyBuf = Buffer.from(trimmed, 'hex');
  } else {
    keyBuf = Buffer.from(trimmed, 'utf8');
  }
  if (keyBuf.length !== 32) {
    throw new Error(`OTP_ENCRYPTION_KEY must be exactly 32 bytes (got ${keyBuf.length} bytes).`);
  }
  return keyBuf;
}

function hashOtp(otp, secret) {
  if (otp == null || String(otp).trim() === '') {
    throw new Error('OTP value required for hashing.');
  }
  const hmacSecret = secret || getOtpHmacSecret();
  return crypto.createHmac('sha256', hmacSecret).update(String(otp).trim()).digest('hex');
}

function encryptOtp(otp, encryptionKey) {
  if (otp == null || String(otp).trim() === '') {
    throw new Error('OTP value required for encryption.');
  }
  const key = getOtpEncryptionKey(encryptionKey);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  let enc = cipher.update(String(otp).trim(), 'utf8', 'hex');
  enc += cipher.final('hex');
  const tag = cipher.getAuthTag().toString('hex');
  return `${iv.toString('hex')}:${tag}:${enc}`;
}

function decryptOtp(encryptedStr, encryptionKey) {
  try {
    if (!encryptedStr || typeof encryptedStr !== 'string') return null;
    const parts = encryptedStr.split(':');
    if (parts.length !== 3) return null;
    const [ivHex, tagHex, dataHex] = parts;
    const key = getOtpEncryptionKey(encryptionKey);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    let dec = decipher.update(dataHex, 'hex', 'utf8');
    dec += decipher.final('utf8');
    return dec;
  } catch {
    return null;
  }
}

/**
 * Returns a user-scoped Supabase client when an Authorization header is provided,
 * allowing PostgreSQL Row Level Security (RLS) to evaluate auth.uid() naturally.
 * Falls back to the singleton base client for unauthenticated read operations.
 *
 * @param {import('express').Request} [req]
 * @returns {import('@supabase/supabase-js').SupabaseClient}
 */
function getSupabaseClient(req) {
  // Use privileged service client for server-side trusted operations when configured
  const serviceClient = baseSupabase.getServiceClient ? baseSupabase.getServiceClient() : null;
  if (serviceClient) {
    return serviceClient;
  }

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
 * Security: Decrypts OTP ONLY if caller is verified as the requester AND pickup is confirmed.
 */
function formatRequest(row, caller) {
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

  // Determine if caller is the verified requester or material owner
  const callerEmail = (caller && caller.email ? caller.email : '').toLowerCase();
  const callerUid = caller && (caller.id || caller.userId || caller.sub);
  const isRequesterCaller = Boolean(
    caller &&
    ((callerUid && (String(callerUid) === String(row.requester_id) || String(callerUid) === String(reqUser.id) || String(callerUid) === String(reqUser.supabase_uid))) ||
     (callerEmail && requesterEmail && callerEmail === requesterEmail.toLowerCase()))
  );
  const isOwnerCaller = Boolean(
    caller &&
    ((callerUid && (String(callerUid) === String(row.owner_id) || String(callerUid) === String(ownUser.id) || String(callerUid) === String(ownUser.supabase_uid))) ||
     (callerEmail && ownerEmail && callerEmail === ownerEmail.toLowerCase()))
  );

  let plainOtp = null;
  const isExpired = Boolean(row.otp_expires_at && new Date(row.otp_expires_at) < new Date());
  if (isRequesterCaller && row.pickup_confirmed && row.otp_encrypted && !isExpired) {
    try {
      plainOtp = decryptOtp(row.otp_encrypted);
    } catch (e) {
      plainOtp = null;
    }
  }

  // PRIVACY ENFORCEMENT: Restrict recipient PII to ONLY verified requester or material owner
  const isAuthorizedParty = isRequesterCaller || isOwnerCaller;
  const safeRecipientName = isAuthorizedParty ? (row.recipient_name || null) : null;
  const safeContactNumber = isAuthorizedParty ? (row.contact_number || null) : null;
  const safeDeliveryAddress = isAuthorizedParty ? (row.delivery_address || null) : null;
  const safeDeliveryCity = isAuthorizedParty ? (row.delivery_city || null) : null;
  const safeDeliveryState = isAuthorizedParty ? (row.delivery_state || null) : null;
  const safeDeliveryPincode = isAuthorizedParty ? (row.delivery_pincode || null) : null;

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
      phone: isAuthorizedParty ? requesterPhone : null
    },
    reason: row.reason,
    handover: row.handover_method,
    status: row.status || 'pending',
    // Handover details
    meetupLocation: row.meetup_location || null,
    pickupDate: row.pickup_date || null,
    pickupTime: row.pickup_time || null,
    pickupConfirmed: Boolean(row.pickup_confirmed),
    ownerConfirmedAt: row.owner_confirmed_at ? new Date(row.owner_confirmed_at).toISOString() : null,
    requesterConfirmedAt: row.requester_confirmed_at ? new Date(row.requester_confirmed_at).toISOString() : null,
    // Security: OTP is only exposed to verified requester when pickup is confirmed
    otp: plainOtp,
    otpExpiresAt: row.otp_expires_at ? new Date(row.otp_expires_at).toISOString() : null,
    // Courier details (PII masked for unauthorized users)
    recipientName: safeRecipientName,
    contactNumber: safeContactNumber,
    deliveryAddress: safeDeliveryAddress,
    deliveryCity: safeDeliveryCity,
    deliveryState: safeDeliveryState,
    deliveryPincode: safeDeliveryPincode,
    courierName: row.courier_name || null,
    trackingNumber: row.tracking_number || null,
    dispatchedAt: row.dispatched_at ? new Date(row.dispatched_at).toISOString() : null,
    completedAt: row.completed_at ? new Date(row.completed_at).toISOString() : null,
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

    // Optional caller resolution for safe OTP decryption
    let caller = null;
    try {
      const authHeader = req.headers ? req.headers.authorization : null;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        const resolved = await resolveCaller(req);
        if (!resolved.error) caller = resolved;
      }
    } catch {}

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

    const requests = (rows || []).map(r => formatRequest(r, caller));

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

    const {
      materialId,
      reason,
      handover,
      meetupLocation,
      pickupDate,
      pickupTime,
      recipientName,
      contactNumber,
      deliveryAddress,
      deliveryCity,
      deliveryState,
      deliveryPincode
    } = req.body;

    if (!materialId || !reason) {
      return res.status(400).json({
        success: false,
        message: 'Please provide materialId and reason.'
      });
    }

    const chosenHandover = handover ? String(handover).trim() : null;

    // Validate fields according to selected handover method
    if (chosenHandover === 'Pick Up') {
      if (!meetupLocation || !pickupDate || !pickupTime) {
        return res.status(400).json({
          success: false,
          message: 'Please provide meetup location, preferred collection date, and preferred collection time for pick up.'
        });
      }
    } else if (chosenHandover === 'Courier / Postal Delivery') {
      if (!recipientName || !contactNumber || !deliveryAddress || !deliveryCity || !deliveryState || !deliveryPincode) {
        return res.status(400).json({
          success: false,
          message: 'Please provide recipient name, contact number, delivery address, city, state, and PIN code for courier delivery.'
        });
      }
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
    const insertPayload = {
      material_id: numMatId,
      requester_id: requester.id,
      owner_id: material.user_id,
      reason: reason.trim(),
      handover_method: chosenHandover || 'Pick Up',
      status: 'pending',
      meetup_location: meetupLocation ? String(meetupLocation).trim() : null,
      pickup_date: pickupDate ? String(pickupDate).trim() : null,
      pickup_time: pickupTime ? String(pickupTime).trim() : null,
      pickup_confirmed: false,
      recipient_name: recipientName ? String(recipientName).trim() : null,
      contact_number: contactNumber ? String(contactNumber).trim() : null,
      delivery_address: deliveryAddress ? String(deliveryAddress).trim() : null,
      delivery_city: deliveryCity ? String(deliveryCity).trim() : null,
      delivery_state: deliveryState ? String(deliveryState).trim() : null,
      delivery_pincode: deliveryPincode ? String(deliveryPincode).trim() : null
    };

    const { data: createdReq, error: insertErr } = await client
      .from('material_requests')
      .insert(insertPayload)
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
          message: `${requester.full_name} submitted a request for your listing "${material.title}". Handover: ${chosenHandover || 'Pick Up'}.`,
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
        }, caller)
      });
    }

    return res.status(201).json({
      success: true,
      message: 'Request submitted successfully.',
      request: formatRequest(fullReq, caller)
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

    // Authenticate caller first
    const caller = await resolveCaller(req);
    if (caller.error) {
      return res.status(caller.statusCode || 401).json({ success: false, message: caller.error });
    }

    let currentReq = null;
    let targetNumericId = numericId;

    // Fetch existing request with embedded relations
    const { data: directReq, error: fetchErr } = await client
      .from('material_requests')
      .select('*, material:materials!material_id(id, title, user_id, status), owner:users!owner_id(id, email), requester:users!requester_id(id, email)')
      .eq('id', numericId)
      .maybeSingle();

    if (directReq) {
      currentReq = directReq;
    } else if (numericId > 1000000000) {
      // Reconcile client timestamp ID with active database request
      const callerEmail = caller.email.toLowerCase();
      const { data: candidates } = await client
        .from('material_requests')
        .select('*, material:materials!material_id(id, title, user_id, status), owner:users!owner_id(id, email), requester:users!requester_id(id, email)')
        .order('created_at', { ascending: false });

      if (candidates && candidates.length > 0) {
        const matched = candidates.find(r => {
          const oEmail = (r.owner?.email || '').toLowerCase();
          return oEmail === callerEmail;
        });
        if (matched) {
          currentReq = matched;
          targetNumericId = matched.id;
        }
      }
    }

    if (fetchErr) {
      console.error('updateRequestStatus fetch error:', fetchErr.message);
      return res.status(500).json({ success: false, message: 'Server error updating request status.' });
    }

    if (!currentReq) {
      return res.status(404).json({ success: false, message: 'Request not found.' });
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
        .eq('id', targetNumericId);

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
              message: `The listing owner accepted your request. Handover method: ${currentReq.handover_method || 'Pick Up'}.`,
              related_request_id: targetNumericId,
              is_read: false
            });
        } catch (notifErr) {
          console.warn('Could not insert accepted notification:', notifErr.message);
        }
      }
    } else if (newStatus === 'completed') {
      // SECURITY REQUIREMENT: Direct completion through PATCH /api/requests/:id/status is BLOCKED for Handover requests
      if (currentReq.handover_method === 'Pick Up') {
        return res.status(400).json({
          success: false,
          message: 'Pick Up handover requires OTP verification. The owner must verify the requester OTP to complete handover.'
        });
      }

      if (currentReq.handover_method === 'Courier / Postal Delivery') {
        return res.status(400).json({
          success: false,
          message: 'Courier requests cannot be completed directly. The requester must confirm receipt via POST /api/requests/:id/confirm-receipt after package dispatch.'
        });
      }

      if (callerEmail !== ownerEmail && callerEmail !== requesterEmail) {
        return res.status(403).json({
          success: false,
          message: 'Unauthorized. Only the material owner or requester can complete this request.'
        });
      }

      const { error: updateErr } = await client
        .from('material_requests')
        .update({ status: newStatus, completed_at: new Date().toISOString() })
        .eq('id', targetNumericId);

      if (updateErr) {
        console.error('updateRequestStatus update error:', updateErr.message);
        return res.status(400).json({ success: false, message: updateErr.message || 'Server error updating request status.' });
      }

      // Also update material status
      if (currentReq.material_id) {
        await client
          .from('materials')
          .update({ status: 'Completed' })
          .eq('id', currentReq.material_id);
      }
    } else if (newStatus === 'cancelled') {
      if (callerEmail !== ownerEmail && callerEmail !== requesterEmail) {
        return res.status(403).json({ success: false, message: 'Unauthorized to cancel this request.' });
      }

      const { error: updateErr } = await client
        .from('material_requests')
        .update({ status: newStatus })
        .eq('id', targetNumericId);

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

/**
 * Confirm or update meetup pickup arrangements
 * @route PATCH /api/requests/:id/pickup
 */
const confirmOrUpdatePickup = async (req, res) => {
  try {
    const rawId = req.params.id;
    const numericId = Number(String(rawId).replace(/^REQ-/i, ''));
    if (isNaN(numericId) || numericId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid request ID.' });
    }

    const caller = await resolveCaller(req);
    if (caller.error) {
      return res.status(caller.statusCode || 401).json({ success: false, message: caller.error });
    }

    const client = getSupabaseClient(req);
    let currentReq = null;
    let targetNumericId = numericId;

    const { data: directReq, error: fetchErr } = await client
      .from('material_requests')
      .select('*, material:materials!material_id(id, title, user_id), owner:users!owner_id(id, email, full_name), requester:users!requester_id(id, email, full_name)')
      .eq('id', numericId)
      .maybeSingle();

    if (directReq) {
      currentReq = directReq;
    } else if (numericId > 1000000000) {
      // Reconcile client timestamp ID with active database request
      const callerEmail = caller.email.toLowerCase();
      const bodyMatId = req.body && req.body.materialId ? Number(String(req.body.materialId).replace(/^MAT-/i, '')) : null;
      const bodyReqEmail = req.body && req.body.requesterEmail ? String(req.body.requesterEmail).trim().toLowerCase() : null;

      let fallbackQuery = client
        .from('material_requests')
        .select('*, material:materials!material_id(id, title, user_id), owner:users!owner_id(id, email, full_name), requester:users!requester_id(id, email, full_name)')
        .eq('status', 'accepted')
        .order('created_at', { ascending: false });

      if (bodyMatId && !isNaN(bodyMatId) && bodyMatId > 0) {
        fallbackQuery = fallbackQuery.eq('material_id', bodyMatId);
      }

      const { data: candidates, error: candidateErr } = await fallbackQuery;
      if (candidateErr) {
        console.error('Legacy request reconciliation error:', candidateErr.message);
        return res.status(500).json({ success: false, message: 'Server error resolving request record.' });
      }

      const matches = (candidates || []).filter(r => {
        const oEmail = (r.owner?.email || '').toLowerCase();
        const rEmail = (r.requester?.email || '').toLowerCase();
        // Verify authenticated caller is either the owner or the requester
        const callerAuthorized = (callerEmail === oEmail || callerEmail === rEmail);
        if (!callerAuthorized) return false;
        // If requester email was supplied from client context, match it strictly
        if (bodyReqEmail && rEmail !== bodyReqEmail) return false;
        return true;
      });

      if (matches.length === 0) {
        return res.status(404).json({
          success: false,
          message: 'No matching accepted request found in database for this material.'
        });
      }

      if (matches.length > 1) {
        return res.status(409).json({
          success: false,
          message: 'Multiple active requests found for this material. Ambiguous resolution rejected.'
        });
      }

      // Exactly one matching database request verified
      currentReq = matches[0];
      targetNumericId = currentReq.id;
    }

    if (fetchErr || !currentReq) {
      return res.status(404).json({ success: false, message: 'Request not found.' });
    }

    const callerEmail = caller.email.toLowerCase();
    const ownerEmail = (currentReq.owner?.email || '').toLowerCase();
    const requesterEmail = (currentReq.requester?.email || '').toLowerCase();

    if (callerEmail !== ownerEmail && callerEmail !== requesterEmail) {
      return res.status(403).json({ success: false, message: 'Unauthorized to modify pickup arrangement for this request.' });
    }

    if (currentReq.status !== 'accepted') {
      return res.status(400).json({ success: false, message: 'Pickup arrangements can only be confirmed for accepted requests.' });
    }

    const { meetupLocation, pickupDate, pickupTime, confirm } = req.body;

    const updates = {};
    const nowIso = new Date().toISOString();

    const targetLoc = meetupLocation !== undefined ? (meetupLocation ? String(meetupLocation).trim() : null) : currentReq.meetup_location;
    const targetDate = pickupDate !== undefined ? (pickupDate ? String(pickupDate).trim() : null) : currentReq.pickup_date;
    const targetTime = pickupTime !== undefined ? (pickupTime ? String(pickupTime).trim() : null) : currentReq.pickup_time;

    // Detect if meetup arrangement details were modified
    const locChanged = meetupLocation !== undefined && String(meetupLocation).trim() !== (currentReq.meetup_location || '').trim();
    const dateChanged = pickupDate !== undefined && String(pickupDate).trim() !== (currentReq.pickup_date || '').trim();
    const timeChanged = pickupTime !== undefined && String(pickupTime).trim() !== (currentReq.pickup_time || '').trim();
    const arrangementChanged = locChanged || dateChanged || timeChanged;

    if (meetupLocation !== undefined) updates.meetup_location = targetLoc;
    if (pickupDate !== undefined) updates.pickup_date = targetDate;
    if (pickupTime !== undefined) updates.pickup_time = targetTime;

    let ownerConfirmed = Boolean(currentReq.owner_confirmed_at);
    let requesterConfirmed = Boolean(currentReq.requester_confirmed_at);

    // If arrangement changed, invalidate previous confirmations and wipe existing OTP
    if (arrangementChanged) {
      ownerConfirmed = false;
      requesterConfirmed = false;
      updates.owner_confirmed_at = null;
      updates.requester_confirmed_at = null;
      updates.pickup_confirmed = false;
      updates.otp_hash = null;
      updates.otp_encrypted = null;
      updates.otp_expires_at = null;
      updates.otp_attempts = 0;
    }

    // Process confirmation from current caller
    const isExplicitConfirm = confirm === true || confirm === 'true';
    if (isExplicitConfirm) {
      if (callerEmail === ownerEmail) {
        ownerConfirmed = true;
        updates.owner_confirmed_at = nowIso;
      }
      if (callerEmail === requesterEmail) {
        requesterConfirmed = true;
        updates.requester_confirmed_at = nowIso;
      }
    }

    let plainOtp = null;
    let bothConfirmed = false;

    // Both parties must confirm the same arrangement to generate the OTP
    if (ownerConfirmed && requesterConfirmed) {
      bothConfirmed = true;
      updates.pickup_confirmed = true;

      // Generate secure 6-digit random OTP
      plainOtp = String(crypto.randomInt(100000, 1000000));
      updates.otp_hash = hashOtp(plainOtp);
      updates.otp_encrypted = encryptOtp(plainOtp);
      // Expiry: 48 hours from now
      updates.otp_expires_at = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
      updates.otp_attempts = 0;
    } else {
      updates.pickup_confirmed = false;
    }

    const { error: updateErr } = await client
      .from('material_requests')
      .update(updates)
      .eq('id', targetNumericId);

    if (updateErr) {
      console.error('confirmOrUpdatePickup error:', updateErr.message);
      return res.status(400).json({ success: false, message: updateErr.message || 'Error updating pickup arrangement.' });
    }

    const matTitle = currentReq.material?.title || 'Educational Material';
    if (bothConfirmed) {
      try {
        await client.from('notifications').insert([
          {
            user_id: currentReq.requester_id,
            type: 'pickup_confirmed',
            title: `Pickup Confirmed: ${matTitle}`,
            message: `Both parties agreed to the pickup on ${updates.pickup_date || currentReq.pickup_date} at ${updates.pickup_time || currentReq.pickup_time} (${updates.meetup_location || currentReq.meetup_location}). Your handover OTP is ready in My Requests.`,
            related_request_id: targetNumericId,
            is_read: false
          },
          {
            user_id: currentReq.owner_id,
            type: 'pickup_confirmed',
            title: `Pickup Confirmed: ${matTitle}`,
            message: `Both parties agreed to the pickup on ${updates.pickup_date || currentReq.pickup_date} at ${updates.pickup_time || currentReq.pickup_time}. Verify the requester OTP upon collection.`,
            related_request_id: targetNumericId,
            is_read: false
          }
        ]);
      } catch (notifErr) {
        console.warn('Could not insert pickup notification:', notifErr.message);
      }
    } else if (arrangementChanged) {
      try {
        const otherUserId = callerEmail === ownerEmail ? currentReq.requester_id : currentReq.owner_id;
        const proposerName = callerEmail === ownerEmail ? 'owner' : 'requester';
        await client.from('notifications').insert({
          user_id: otherUserId,
          type: 'pickup_rescheduled',
          title: `Pickup Rescheduled: ${matTitle}`,
          message: `The ${proposerName} proposed a new meetup arrangement: ${updates.meetup_location || currentReq.meetup_location} on ${updates.pickup_date || currentReq.pickup_date} at ${updates.pickup_time || currentReq.pickup_time}. Please review and confirm.`,
          related_request_id: targetNumericId,
          is_read: false
        });
      } catch (notifErr) {
        console.warn('Could not insert rescheduling notification:', notifErr.message);
      }
    }

    // Return updated request
    const { data: updatedReq } = await client
      .from('material_requests')
      .select('*, material:materials!material_id(*), requester:users!requester_id(*), owner:users!owner_id(*)')
      .eq('id', targetNumericId)
      .single();

    let message = 'Pickup details updated.';
    if (bothConfirmed) {
      message = 'Both parties confirmed the pickup arrangement! Handover OTP has been generated for the requester.';
    } else if (isExplicitConfirm) {
      message = callerEmail === ownerEmail
        ? 'Owner confirmation recorded. Awaiting confirmation from requester.'
        : 'Requester confirmation recorded. Awaiting confirmation from owner.';
    } else if (arrangementChanged) {
      message = 'Meetup arrangement modified. Previous confirmations and OTP invalidated; both parties must re-confirm.';
    }

    return res.status(200).json({
      success: true,
      message,
      request: formatRequest(updatedReq || { ...currentReq, ...updates }, caller)
    });
  } catch (err) {
    console.error('confirmOrUpdatePickup error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error updating pickup arrangement.' });
  }
};

/**
 * Verify OTP entered by material owner upon collection
 * @route POST /api/requests/:id/verify-otp
 */
const verifyOtp = async (req, res) => {
  try {
    const rawId = req.params.id;
    const numericId = Number(String(rawId).replace(/^REQ-/i, ''));
    if (isNaN(numericId) || numericId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid request ID.' });
    }

    const { otp } = req.body;
    if (!otp || String(otp).trim().length !== 6) {
      return res.status(400).json({ success: false, message: 'Please provide a valid 6-digit OTP.' });
    }

    const caller = await resolveCaller(req);
    if (caller.error) {
      return res.status(caller.statusCode || 401).json({ success: false, message: caller.error });
    }

    const client = getSupabaseClient(req);
    const { data: currentReq, error: fetchErr } = await client
      .from('material_requests')
      .select('*, material:materials!material_id(id, title, user_id), owner:users!owner_id(id, email), requester:users!requester_id(id, email)')
      .eq('id', numericId)
      .maybeSingle();

    if (fetchErr || !currentReq) {
      return res.status(404).json({ success: false, message: 'Request not found.' });
    }

    const callerEmail = caller.email.toLowerCase();
    const ownerEmail = (currentReq.owner?.email || '').toLowerCase();

    // STRICT SECURITY: Only owner can verify OTP
    if (callerEmail !== ownerEmail) {
      return res.status(403).json({ success: false, message: 'Only the material owner can verify handover OTP.' });
    }

    if (currentReq.status !== 'accepted') {
      return res.status(400).json({ success: false, message: `Cannot verify OTP for request with status: ${currentReq.status}` });
    }

    if (!currentReq.pickup_confirmed) {
      return res.status(400).json({ success: false, message: 'Pickup arrangement has not been confirmed yet.' });
    }

    if (!currentReq.otp_hash) {
      return res.status(400).json({ success: false, message: 'No active OTP found for this handover.' });
    }

    // Check expiry
    if (currentReq.otp_expires_at && new Date(currentReq.otp_expires_at) < new Date()) {
      return res.status(400).json({ success: false, message: 'Handover OTP has expired. Please confirm a new pickup arrangement.' });
    }

    // Check max attempts
    const attempts = currentReq.otp_attempts || 0;
    if (attempts >= 5) {
      return res.status(429).json({ success: false, message: 'Maximum verification attempts exceeded. Please reschedule the pickup arrangement.' });
    }

    // Hash check with timingSafeEqual
    const inputHash = hashOtp(String(otp).trim());
    const isMatch = crypto.timingSafeEqual(Buffer.from(inputHash, 'hex'), Buffer.from(currentReq.otp_hash, 'hex'));

    if (!isMatch) {
      // FIX 2: Call increment_otp_attempts using trusted server-side service-role client
      // Never use user-scoped JWT client. Fail securely if server client unavailable or RPC fails.
      const serviceClient = baseSupabase.getServiceClient
        ? baseSupabase.getServiceClient()
        : null;

      if (!serviceClient) {
        return res.status(500).json({
          message: 'Secure OTP verification is temporarily unavailable.'
        });
      }

      if (typeof serviceClient.rpc !== 'function') {
        return res.status(500).json({
          message: 'Secure OTP verification is temporarily unavailable.'
        });
      }

      const { data: rpcData, error: rpcErr } = await serviceClient.rpc('increment_otp_attempts', { req_id: numericId });
      if (rpcErr || !rpcData || rpcData.length === 0) {
        console.error('Atomic OTP attempt increment failed securely:', rpcErr?.message);
        return res.status(500).json({
          success: false,
          message: 'Security error: failed to update attempt verification count atomically. Request halted.'
        });
      }

      const resRow = rpcData[0];
      const newAttempts = resRow.new_attempts;
      const maxExceeded = Boolean(resRow.max_exceeded) || newAttempts >= 5;

      if (maxExceeded) {
        return res.status(429).json({
          success: false,
          message: 'Maximum verification attempts exceeded. Please reschedule the pickup arrangement.'
        });
      }

      const remaining = Math.max(0, 5 - newAttempts);
      return res.status(400).json({
        success: false,
        message: `Incorrect OTP. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`
      });
    }

    // Successful verification! Mark completed and clear OTP
    const nowIso = new Date().toISOString();
    await client
      .from('material_requests')
      .update({
        status: 'completed',
        completed_at: nowIso,
        otp_hash: null,
        otp_encrypted: null
      })
      .eq('id', numericId);

    // Update material status to Completed
    if (currentReq.material_id) {
      await client
        .from('materials')
        .update({ status: 'Completed' })
        .eq('id', currentReq.material_id);
    }

    // Notify requester and owner
    const matTitle = currentReq.material?.title || 'Educational Material';
    try {
      await client.from('notifications').insert([
        {
          user_id: currentReq.requester_id,
          type: 'handover_completed',
          title: `Handover Verified: ${matTitle}`,
          message: `The owner verified your OTP and confirmed handover of "${matTitle}". Thank you for using BookCycle!`,
          related_request_id: numericId,
          is_read: false
        },
        {
          user_id: currentReq.owner_id,
          type: 'handover_completed',
          title: `Handover Completed: ${matTitle}`,
          message: `Handover verified successfully. Your listing for "${matTitle}" is now marked as Completed.`,
          related_request_id: numericId,
          is_read: false
        }
      ]);
    } catch (notifErr) {
      console.warn('Could not insert completion notifications:', notifErr.message);
    }

    return res.status(200).json({
      success: true,
      message: 'OTP verified successfully. Handover is marked as completed.',
      status: 'completed'
    });
  } catch (err) {
    console.error('verifyOtp error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error verifying OTP.' });
  }
};

/**
 * Update courier tracking info by owner
 * @route PATCH /api/requests/:id/courier
 */
const updateCourier = async (req, res) => {
  try {
    const rawId = req.params.id;
    const numericId = Number(String(rawId).replace(/^REQ-/i, ''));
    if (isNaN(numericId) || numericId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid request ID.' });
    }

    const { courierName, trackingNumber } = req.body;
    if (!courierName && !trackingNumber) {
      return res.status(400).json({ success: false, message: 'Please provide both courier name and tracking number to record package dispatch.' });
    }
    if (!courierName || !String(courierName).trim()) {
      return res.status(400).json({ success: false, message: 'Courier provider name is required.' });
    }
    if (!trackingNumber || !String(trackingNumber).trim()) {
      return res.status(400).json({ success: false, message: 'Tracking or reference number is required.' });
    }

    const caller = await resolveCaller(req);
    if (caller.error) {
      return res.status(caller.statusCode || 401).json({ success: false, message: caller.error });
    }

    const client = getSupabaseClient(req);
    const { data: currentReq, error: fetchErr } = await client
      .from('material_requests')
      .select('*, material:materials!material_id(id, title), owner:users!owner_id(id, email), requester:users!requester_id(id, email)')
      .eq('id', numericId)
      .maybeSingle();

    if (fetchErr || !currentReq) {
      return res.status(404).json({ success: false, message: 'Request not found.' });
    }

    const callerEmail = caller.email.toLowerCase();
    const ownerEmail = (currentReq.owner?.email || '').toLowerCase();
    if (callerEmail !== ownerEmail) {
      return res.status(403).json({ success: false, message: 'Only the material owner can update courier details.' });
    }

    const nowIso = new Date().toISOString();
    const updates = {
      courier_name: courierName ? String(courierName).trim() : currentReq.courier_name,
      tracking_number: trackingNumber ? String(trackingNumber).trim() : currentReq.tracking_number,
      dispatched_at: nowIso
    };

    const { error: updateErr } = await client
      .from('material_requests')
      .update(updates)
      .eq('id', numericId);

    if (updateErr) {
      return res.status(400).json({ success: false, message: updateErr.message || 'Error updating courier info.' });
    }

    const matTitle = currentReq.material?.title || 'Educational Material';
    try {
      await client.from('notifications').insert({
        user_id: currentReq.requester_id,
        type: 'courier_dispatched',
        title: `Material Dispatched: ${matTitle}`,
        message: `Your material was dispatched via ${updates.courier_name}${updates.tracking_number ? ' with tracking number ' + updates.tracking_number : ''}. Please confirm receipt once received.`,
        related_request_id: numericId,
        is_read: false
      });
    } catch (notifErr) {
      console.warn('Could not insert courier notification:', notifErr.message);
    }

    return res.status(200).json({
      success: true,
      message: 'Courier details updated successfully.',
      courier: updates
    });
  } catch (err) {
    console.error('updateCourier error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error updating courier details.' });
  }
};

/**
 * Confirm receipt by requester for courier delivery
 * @route POST /api/requests/:id/confirm-receipt
 */
const confirmReceipt = async (req, res) => {
  try {
    const rawId = req.params.id;
    const numericId = Number(String(rawId).replace(/^REQ-/i, ''));
    if (isNaN(numericId) || numericId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid request ID.' });
    }

    const caller = await resolveCaller(req);
    if (caller.error) {
      return res.status(caller.statusCode || 401).json({ success: false, message: caller.error });
    }

    const client = getSupabaseClient(req);
    const { data: currentReq, error: fetchErr } = await client
      .from('material_requests')
      .select('*, material:materials!material_id(id, title), owner:users!owner_id(id, email), requester:users!requester_id(id, email)')
      .eq('id', numericId)
      .maybeSingle();

    if (fetchErr || !currentReq) {
      return res.status(404).json({ success: false, message: 'Request not found.' });
    }

    const callerEmail = caller.email.toLowerCase();
    const requesterEmail = (currentReq.requester?.email || '').toLowerCase();
    if (callerEmail !== requesterEmail) {
      return res.status(403).json({ success: false, message: 'Only the requester can confirm receipt of the material.' });
    }

    if (currentReq.status !== 'accepted') {
      return res.status(400).json({ success: false, message: 'Receipt can only be confirmed for accepted requests.' });
    }

    // DISPATCH PREREQUISITE: Package must be recorded as dispatched before receipt can be confirmed
    if (!currentReq.dispatched_at && (!currentReq.courier_name || !currentReq.tracking_number)) {
      return res.status(400).json({
        success: false,
        message: 'Cannot confirm receipt before material dispatch. The owner must record courier tracking details first.'
      });
    }

    const nowIso = new Date().toISOString();
    await client
      .from('material_requests')
      .update({
        status: 'completed',
        completed_at: nowIso
      })
      .eq('id', numericId);

    if (currentReq.material_id) {
      await client
        .from('materials')
        .update({ status: 'Completed' })
        .eq('id', currentReq.material_id);
    }

    const matTitle = currentReq.material?.title || 'Educational Material';
    try {
      await client.from('notifications').insert([
        {
          user_id: currentReq.owner_id,
          type: 'handover_completed',
          title: `Delivery Confirmed: ${matTitle}`,
          message: `The requester confirmed receipt of "${matTitle}". The request is now Completed.`,
          related_request_id: numericId,
          is_read: false
        },
        {
          user_id: currentReq.requester_id,
          type: 'handover_completed',
          title: `Receipt Confirmed: ${matTitle}`,
          message: `You confirmed receipt of "${matTitle}". Thank you for using BookCycle!`,
          related_request_id: numericId,
          is_read: false
        }
      ]);
    } catch (notifErr) {
      console.warn('Could not insert receipt notification:', notifErr.message);
    }

    return res.status(200).json({
      success: true,
      message: 'Receipt confirmed and request marked as completed.',
      status: 'completed'
    });
  } catch (err) {
    console.error('confirmReceipt error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error confirming receipt.' });
  }
};

module.exports = {
  getRequests,
  createRequest,
  updateRequestStatus,
  confirmOrUpdatePickup,
  verifyOtp,
  updateCourier,
  confirmReceipt,
  // Export cryptographic helpers for testing/consistency
  hashOtp,
  encryptOtp,
  decryptOtp
};
