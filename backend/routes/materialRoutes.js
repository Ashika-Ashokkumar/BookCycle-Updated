const express = require('express');
const {
  getMaterials,
  getMaterialById,
  createMaterial,
  updateMaterial,
  updateMaterialStatus
} = require('../controllers/materialController');

const router = express.Router();

router.get('/', getMaterials);
router.get('/:id', getMaterialById);
router.post('/', createMaterial);
router.put('/:id', updateMaterial);
router.patch('/:id/status', updateMaterialStatus);

module.exports = router;
