const { pool } = require('../config/db');
const { resolveCaller } = require('../middleware/auth');

/**
 * Format database material row to frontend-compatible object
 */
function formatMaterial(row) {
  if (!row) return null;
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
      name: row.owner_name || 'Academic Scholar',
      fullName: row.owner_name || 'Academic Scholar',
      email: row.owner_email || '',
      role: row.owner_role || 'Student',
      city: row.owner_city || row.city,
      area: row.owner_area || row.area,
      phone: row.owner_phone || null
    },
    date: row.created_at ? new Date(row.created_at).toISOString().slice(0, 10) : '',
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : new Date().toISOString()
  };
}

/**
 * Helper to resolve user ID by ID or Email
 */
async function resolveUserId(userId, email) {
  if (userId) {
    const [rows] = await pool.query('SELECT id, full_name, email, role, city, area FROM users WHERE id = ?', [userId]);
    if (rows.length > 0) return rows[0];
  }
  if (email) {
    const trimmed = email.trim().toLowerCase();
    const [rows] = await pool.query('SELECT id, full_name, email, role, city, area FROM users WHERE email = ?', [trimmed]);
    if (rows.length > 0) return rows[0];
    // If not found in MySQL, check if we need to auto-create user record
    const [insertResult] = await pool.query(
      `INSERT INTO users (full_name, email, password_hash, role, city, area, status)
       VALUES (?, ?, 'supabase_managed', 'Student', 'Madurai', 'General', 'Active')`,
      [trimmed.split('@')[0], trimmed]
    );
    return {
      id: insertResult.insertId,
      full_name: trimmed.split('@')[0],
      email: trimmed,
      role: 'Student',
      city: 'Madurai',
      area: 'General'
    };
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

    let query = `
      SELECT m.*,
             u.full_name as owner_name,
             u.email as owner_email,
             u.role as owner_role,
             u.city as owner_city,
             u.area as owner_area,
             u.phone as owner_phone
      FROM materials m
      JOIN users u ON m.user_id = u.id
      WHERE 1=1
    `;
    const params = [];

    // Filter by owner
    if (ownerEmail) {
      query += ' AND u.email = ?';
      params.push(ownerEmail.trim().toLowerCase());
    } else if (userId) {
      query += ' AND m.user_id = ?';
      params.push(Number(userId));
    } else if (status) {
      if (status.toLowerCase() !== 'all') {
        query += ' AND m.status = ?';
        params.push(status);
      }
    } else {
      // Public default: show Available and Reserved
      query += " AND m.status IN ('Available', 'Reserved')";
    }

    if (purpose && purpose.toLowerCase() !== 'all') {
      query += ' AND m.purpose = ?';
      params.push(purpose);
    }

    if (category && category.toLowerCase() !== 'all') {
      query += ' AND m.category = ?';
      params.push(category);
    }

    if (city && city.toLowerCase() !== 'all') {
      query += ' AND m.city = ?';
      params.push(city);
    }

    if (q && q.trim()) {
      const term = `%${q.trim()}%`;
      query += ' AND (m.title LIKE ? OR m.subject LIKE ? OR m.description LIKE ?)';
      params.push(term, term, term);
    }

    query += ' ORDER BY m.created_at DESC';

    const [rows] = await pool.query(query, params);
    const materials = rows.map(formatMaterial);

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

    const [rows] = await pool.query(`
      SELECT m.*,
             u.full_name as owner_name,
             u.email as owner_email,
             u.role as owner_role,
             u.city as owner_city,
             u.area as owner_area,
             u.phone as owner_phone
      FROM materials m
      JOIN users u ON m.user_id = u.id
      WHERE m.id = ?
      LIMIT 1
    `, [numericId]);

    if (rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Material not found.' });
    }

    return res.status(200).json({
      success: true,
      material: formatMaterial(rows[0])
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

    const owner = await resolveUserId(null, caller.email);
    if (!owner) {
      return res.status(401).json({
        success: false,
        message: 'Valid authenticated owner identification required.'
      });
    }

    const [result] = await pool.query(
      `INSERT INTO materials
         (user_id, title, purpose, category, material_condition, quantity, subject, city, area, description, instructions, status, requests_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Available', 0)`,
      [
        owner.id,
        title.trim(),
        purpose,
        category.trim(),
        condition.trim(),
        String(parsedQty),
        (subject || 'General Studies').trim(),
        city.trim(),
        (area || 'General').trim(),
        description ? description.trim() : null,
        instructions ? instructions.trim() : null
      ]
    );

    const newId = result.insertId;

    // Fetch and return complete record
    const [createdRows] = await pool.query(`
      SELECT m.*,
             u.full_name as owner_name,
             u.email as owner_email,
             u.role as owner_role,
             u.city as owner_city,
             u.area as owner_area,
             u.phone as owner_phone
      FROM materials m
      JOIN users u ON m.user_id = u.id
      WHERE m.id = ?
    `, [newId]);

    const formatted = formatMaterial(createdRows[0]);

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

    const [existing] = await pool.query(`
      SELECT m.*, u.email as owner_email
      FROM materials m
      JOIN users u ON m.user_id = u.id
      WHERE m.id = ?
    `, [numericId]);

    if (existing.length === 0) {
      return res.status(404).json({ success: false, message: 'Material not found.' });
    }

    // Ownership check: require caller identity and verify owner
    const caller = await resolveCaller(req);
    if (caller.error) {
      return res.status(caller.statusCode || 401).json({ success: false, message: caller.error });
    }

    if (caller.email !== existing[0].owner_email.toLowerCase()) {
      return res.status(403).json({ success: false, message: 'Unauthorized. You can only update your own listings.' });
    }

    await pool.query(
      `UPDATE materials SET
         title = COALESCE(?, title),
         purpose = COALESCE(?, purpose),
         category = COALESCE(?, category),
         material_condition = COALESCE(?, material_condition),
         quantity = COALESCE(?, quantity),
         subject = COALESCE(?, subject),
         city = COALESCE(?, city),
         area = COALESCE(?, area),
         description = COALESCE(?, description),
         instructions = COALESCE(?, instructions),
         status = COALESCE(?, status)
       WHERE id = ?`,
      [
        title ? title.trim() : null,
        purpose || null,
        category ? category.trim() : null,
        condition ? condition.trim() : null,
        quantity ? String(quantity).trim() : null,
        subject ? subject.trim() : null,
        city ? city.trim() : null,
        area ? area.trim() : null,
        description ? description.trim() : null,
        instructions ? instructions.trim() : null,
        status || null,
        numericId
      ]
    );

    const [updatedRows] = await pool.query(`
      SELECT m.*,
             u.full_name as owner_name,
             u.email as owner_email,
             u.role as owner_role,
             u.city as owner_city,
             u.area as owner_area,
             u.phone as owner_phone
      FROM materials m
      JOIN users u ON m.user_id = u.id
      WHERE m.id = ?
    `, [numericId]);

    return res.status(200).json({
      success: true,
      message: 'Material updated successfully.',
      material: formatMaterial(updatedRows[0])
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

    const [existing] = await pool.query(`
      SELECT m.*, u.email as owner_email
      FROM materials m
      JOIN users u ON m.user_id = u.id
      WHERE m.id = ?
    `, [numericId]);

    if (existing.length === 0) {
      return res.status(404).json({ success: false, message: 'Material not found.' });
    }

    // Require and verify caller identity
    const caller = await resolveCaller(req);
    if (caller.error) {
      return res.status(caller.statusCode || 401).json({ success: false, message: caller.error });
    }

    if (caller.email !== existing[0].owner_email.toLowerCase()) {
      return res.status(403).json({ success: false, message: 'Unauthorized. Only the material owner can change its status.' });
    }

    await pool.query('UPDATE materials SET status = ? WHERE id = ?', [status, numericId]);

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
