'use strict';
const express = require('express');
const hybrid = require('../hybrid');
const router = express.Router();
router.get('/', (req, res) => res.json(hybrid.dashboard()));
module.exports = router;
