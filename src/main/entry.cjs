'use strict';

const { app } = require('electron');
const { boot } = require('./index.cjs');

boot().catch(error => {
  console.error(error);
  app.exit(1);
});
