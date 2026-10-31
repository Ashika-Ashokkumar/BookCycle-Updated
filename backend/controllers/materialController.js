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
 * Format database material row to frontend-compatible object.
 * Seamlessly handles both flat MySQL row formats and Supabase embedded owner objects.
 */
function formatMaterial(row) {
  if (!row) return null;
  const ownerObj = row.owner || row.users || {};
  const ownerName = row.owner_name || ownerObj.full_name || 'Academic Scholar';
  const ownerEmail = row.owner_email || ownerObj.email || '';
  const ownerRole = row.owner_role || ownerObj.role || 'Student';
  const ownerCity = row.owner_city || ownerObj.city || row.city;
  const ownerArea = row.owner_area || ownerObj.area || row.area;
  const ownerPhone = row.owner_phone !== undefined ? row.owner_phone : (ownerObj.phone !== undefined ? ownerObj.phone : null);

  return {
    id: row.id,
    code: 'MAT-' + row.id,
    title: row.title,
    purpose: row.purpose,
    category: row.category,
    condition: row.material_condition,
    quantity: String(row.quantity || '1'),
    subject: row.subject,
    city: row.city,
    area: row.area,
    description: row.description || '',
    instructions: row.instructions || '',
    image: '',
    status: row.status || 'Available',
    requests: row.requests_count || 0,
    owner: {
      id: row.user_id,
      name: ownerName,
      fullName: ownerName,
      email: ownerEmail,
      role: ownerRole,
      city: ownerCity,
      area: ownerArea,
      phone: ownerPhone
    },
    date: row.created_at ? new Date(row.created_at).toISOString().slice(0, 10) : '',
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString()
  };
}

/**
 * Helper to resolve internal user record by ID, Email, or Supabase Auth UID.
 */
async function resolveUserId(client, userId, email, callerUid) {
  if (callerUid) {
    const { data: userByUid } = await client
      .from('users')
      .select('id, full_name, email, role, city, area')
      .eq('supabase_uid', callerUid)
      .maybeSingle();

    if (userByUid) return userByUid;
  }

  if (userId) {
    const isNumeric = Number.isInteger(Number(userId));
    if (isNumeric) {
      const { data: userById } = await client
        .from('users')
        .select('id, full_name, email, role, city, area')
        .eq('id', Number(userId))
        .maybeSingle();

      if (userById) return userById;
    }
  }

  if (email) {
    const trimmed = email.trim().toLowerCase();
    const { data: userByEmail } = await client
      .from('users')
      .select('id, full_name, email, role, city, area')
      .eq('email', trimmed)
      .maybeSingle();

    if (userByEmail) return userByEmail;

    // Auto-create user record in public.users if not yet synchronized
    const { data: insertResult, error: insertError } = await client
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
      .select('id, full_name, email, role, city, area')
      .single();

    if (!insertError && insertResult) {
      return insertResult;
    }
  }

  return null;
}

/**
 * List / Search materials
 * @route GET /api/materials
 */
const getMaterials = async (req, res) => {
  try {
    const { purpose, category, city, status, q, ownerEmail, userId } = req.query;
    const client = getSupabaseClient(req);

    let query = client
      .from('materials')
      .select('*, owner:users!user_id(id, full_name, email, role, city, area, phone)')
      .order('created_at', { ascending: false });

    // Filter by owner email or userId
    if (ownerEmail) {
      const trimmedEmail = ownerEmail.trim().toLowerCase();
      const { data: userRow } = await client
        .from('users')
        .select('id')
        .eq('email', trimmedEmail)
        .maybeSingle();

      if (userRow) {
        query = query.eq('user_id', userRow.id);
      } else {
        return res.status(200).json({ success: true, count: 0, materials: [] });
      }
    } else if (userId) {
      const numUserId = Number(userId);
      if (!isNaN(numUserId)) {
        query = query.eq('user_id', numUserId);
      }
    }

    // Filter by status
    if (status) {
      if (status.toLowerCase() !== 'all') {
        query = query.eq('status', status);
      }
    } else {
      // Public default: show Available and Reserved
      query = query.in('status', ['Available', 'Reserved']);
    }

    if (purpose && purpose.toLowerCase() !== 'all') {
      query = query.eq('purpose', purpose);
    }

    if (category && category.toLowerCase() !== 'all') {
      query = query.eq('category', category);
    }

    if (city && city.toLowerCase() !== 'all') {
      query = query.eq('city', city);
    }

    if (q && q.trim()) {
      const term = q.trim();
      query = query.or(`title.ilike.%${term}%,subject.ilike.%${term}%,description.ilike.%${term}%`);
    }

    const { data: rows, error } = await query;

    if (error) {
      console.error('getMaterials query error:', error.message);
      return res.status(500).json({
        success: false,
        message: 'Server error retrieving materials.'
      });
    }

    const materials = (rows || []).map(formatMaterial);

    return res.status(200).json({
      success: true,
      count: materials.length,
      materials
    });
  } catch (err) {
    console.error('getMaterials error:', err.message);
    return res.status(500).json({
      success: false,
      message: 'Server error retrieving materials.'
    });
  }
};

/**
 * Get material by ID
 * @route GET /api/materials/:id
 */
const getMaterialById = async (req, res) => {
  try {
    const rawId = req.params.id;
    const numericId = Number(String(rawId).replace(/^MAT-/i, ''));

    if (isNaN(numericId)) {
      return res.status(400).json({ success: false, message: 'Invalid material ID.' });
    }

    const client = getSupabaseClient(req);

    const { data: row, error } = await client
      .from('materials')
      .select('*, owner:users!user_id(id, full_name, email, role, city, area, phone)')
      .eq('id', numericId)
      .maybeSingle();

    if (error) {
      console.error('getMaterialById error:', error.message);
      return res.status(500).json({ success: false, message: 'Server error retrieving material.' });
    }

    if (!row) {
      return res.status(404).json({ success: false, message: 'Material not found.' });
    }

    return res.status(200).json({
      success: true,
      material: formatMaterial(row)
    });
  } catch (err) {
    console.error('getMaterialById error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error retrieving material.' });
  }
};

/**
 * Create a new material listing
 * @route POST /api/materials
 */
const createMaterial = async (req, res) => {
  try {
    const {
      title,
      purpose,
      category,
      condition,
      quantity,
      subject,
      city,
      area,
      description,
      instructions
    } = req.body;

    // Validate required fields
    if (!title || !purpose || !category || !condition || !city) {
      return res.status(400).json({
        success: false,
        message: 'Please provide all required fields: title, purpose, category, condition, and city.'
      });
    }

    const validPurposes = ['Donate', 'Reuse', 'Recycle'];
    if (!validPurposes.includes(purpose)) {
      return res.status(400).json({
        success: false,
        message: 'Purpose must be one of: Donate, Reuse, Recycle.'
      });
    }

    // Validate quantity: must be positive integer between 1 and 1000
    const parsedQty = Number(quantity);
    if (
      quantity === undefined ||
      quantity === null ||
      quantity === '' ||
      !Number.isInteger(parsedQty) ||
      parsedQty < 1 ||
      parsedQty > 1000
    ) {
      return res.status(400).json({
        success: false,
        message: 'Quantity must be a positive integer between 1 and 1000.'
      });
    }

    // Resolve owner strictly from verified token
    const caller = await resolveCaller(req);
    if (caller.error) {
      return res.status(caller.statusCode || 401).json({
        success: false,
        message: caller.error
      });
    }

    const client = getSupabaseClient(req);
    const owner = await resolveUserId(client, null, caller.email, caller.userId);
    if (!owner) {
      return res.status(401).json({
        success: false,
        message: 'Valid authenticated owner identification required.'
      });
    }

    const { data: createdRow, error: insertError } = await client
      .from('materials')
      .insert({
        user_id: owner.id,
        title: title.trim(),
        purpose,
        category: category.trim(),
        material_condition: condition.trim(),
        quantity: String(parsedQty),
        subject: (subject || 'General Studies').trim(),
        city: city.trim(),
        area: (area || 'General').trim(),
        description: description ? description.trim() : null,
        instructions: instructions ? instructions.trim() : null,
        status: 'Available',
        requests_count: 0
      })
      .select('*, owner:users!user_id(id, full_name, email, role, city, area, phone)')
      .single();

    if (insertError) {
      console.error('createMaterial insert error:', insertError.message);
      return res.status(500).json({
        success: false,
        message: 'Server error listing material.'
      });
    }

    const formatted = formatMaterial(createdRow);

    return res.status(201).json({
      success: true,
      message: 'Material listed successfully.',
      material: formatted
    });
  } catch (err) {
    console.error('createMaterial error:', err.message);
    return res.status(500).json({
      success: false,
      message: 'Server error listing material.'
    });
  }
};

/**
 * Update material listing
 * @route PUT /api/materials/:id
 */
const updateMaterial = async (req, res) => {
  try {
    const rawId = req.params.id;
    const numericId = Number(String(rawId).replace(/^MAT-/i, ''));

    if (isNaN(numericId) || numericId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid material ID.' });
    }

    const {
      title,
      purpose,
      category,
      condition,
      quantity,
      subject,
      city,
      area,
      description,
      instructions,
      status
    } = req.body;

    if (quantity !== undefined && quantity !== null && quantity !== '') {
      const parsedQty = Number(quantity);
      if (!Number.isInteger(parsedQty) || parsedQty < 1 || parsedQty > 1000) {
        return res.status(400).json({
          success: false,
          message: 'Quantity must be a positive integer between 1 and 1000.'
        });
      }
    }

    const client = getSupabaseClient(req);

    const { data: existing, error: fetchError } = await client
      .from('materials')
      .select('*, owner:users!user_id(email)')
      .eq('id', numericId)
      .maybeSingle();

    if (fetchError) {
      console.error('updateMaterial fetch error:', fetchError.message);
      return res.status(500).json({ success: false, message: 'Server error updating material.' });
    }

    if (!existing) {
      return res.status(404).json({ success: false, message: 'Material not found.' });
    }

    // Ownership check: require caller identity and verify owner
    const caller = await resolveCaller(req);
    if (caller.error) {
      return res.status(caller.statusCode || 401).json({ success: false, message: caller.error });
    }

    const ownerEmail = (existing.owner && existing.owner.email ? existing.owner.email : '').toLowerCase();
    if (caller.email !== ownerEmail) {
      return res.status(403).json({ success: false, message: 'Unauthorized. You can only update your own listings.' });
    }

    const updates = {};
    if (title !== undefined) updates.title = title.trim();
    if (purpose !== undefined) updates.purpose = purpose;
    if (category !== undefined) updates.category = category.trim();
    if (condition !== undefined) updates.material_condition = condition.trim();
    if (quantity !== undefined && quantity !== null && quantity !== '') updates.quantity = String(quantity).trim();
    if (subject !== undefined) updates.subject = subject.trim();
    if (city !== undefined) updates.city = city.trim();
    if (area !== undefined) updates.area = area.trim();
    if (description !== undefined) updates.description = description ? description.trim() : null;
    if (instructions !== undefined) updates.instructions = instructions ? instructions.trim() : null;
    if (status !== undefined) updates.status = status;

    const { data: updatedRow, error: updateError } = await client
      .from('materials')
      .update(updates)
      .eq('id', numericId)
      .select('*, owner:users!user_id(id, full_name, email, role, city, area, phone)')
      .single();

    if (updateError) {
      console.error('updateMaterial error:', updateError.message);
      return res.status(500).json({ success: false, message: 'Server error updating material.' });
    }

    return res.status(200).json({
      success: true,
      message: 'Material updated successfully.',
      material: formatMaterial(updatedRow)
    });
  } catch (err) {
    console.error('updateMaterial error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error updating material.' });
  }
};

/**
 * Update material status only
 * @route PATCH /api/materials/:id/status
 */
const updateMaterialStatus = async (req, res) => {
  try {
    const rawId = req.params.id;
    const numericId = Number(String(rawId).replace(/^MAT-/i, ''));

    if (isNaN(numericId) || numericId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid material ID.' });
    }

    const { status } = req.body;

    const validStatuses = ['Available', 'Reserved', 'Completed', 'De-listed', 'Cancelled'];
    if (!status || !validStatuses.includes(status)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid status. Allowed: ' + validStatuses.join(', ')
      });
    }

    const client = getSupabaseClient(req);

    const { data: existing, error: fetchError } = await client
      .from('materials')
      .select('*, owner:users!user_id(email)')
      .eq('id', numericId)
      .maybeSingle();

    if (fetchError) {
      console.error('updateMaterialStatus fetch error:', fetchError.message);
      return res.status(500).json({ success: false, message: 'Server error updating status.' });
    }

    if (!existing) {
      return res.status(404).json({ success: false, message: 'Material not found.' });
    }

    // Require and verify caller identity
    const caller = await resolveCaller(req);
    if (caller.error) {
      return res.status(caller.statusCode || 401).json({ success: false, message: caller.error });
    }

    const ownerEmail = (existing.owner && existing.owner.email ? existing.owner.email : '').toLowerCase();
    if (caller.email !== ownerEmail) {
      return res.status(403).json({ success: false, message: 'Unauthorized. Only the material owner can change its status.' });
    }

    const { error: updateError } = await client
      .from('materials')
      .update({ status })
      .eq('id', numericId);

    if (updateError) {
      console.error('updateMaterialStatus update error:', updateError.message);
      return res.status(500).json({ success: false, message: 'Server error updating status.' });
    }

    return res.status(200).json({
      success: true,
      message: `Material status updated to ${status}.`,
      status
    });
  } catch (err) {
    console.error('updateMaterialStatus error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error updating status.' });
  }
};

module.exports = {
  getMaterials,
  getMaterialById,
  createMaterial,
  updateMaterial,
  updateMaterialStatus
};
