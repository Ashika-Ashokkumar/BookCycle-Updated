const express = require('express');
const {
  getCollections,
  createCollection,
  updateCollectionStatus
} = require('../controllers/collectionController');

const router = express.Router();

router.get('/', getCollections);
router.post('/', createCollection);
router.patch('/:id/status', updateCollectionStatus);

module.exports = router;
