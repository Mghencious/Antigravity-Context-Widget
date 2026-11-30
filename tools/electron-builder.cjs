'use strict';

const path = require('node:path');
const brand = require('../src/shared/brand.cjs');

module.exports = {
  appId: brand.appId,
  electronDist: path.dirname(require('electron')),
  productName: brand.name,
  files: ['src/**/*', 'assets/**/*', 'package.json', 'ASSETS.md', 'LICENSE', 'NOTICE.md'],
  extraResources: [{ from: 'build/native', to: 'native', filter: ['*.exe'] }],
  win: { icon: 'assets/icons/app.ico', target: ['dir'], signExecutable: false },
  nsis: {
    artifactName: 'Antigravity-Context-Widget-Setup-${version}-${arch}.${ext}',
    perMachine: false,
    include: 'tools/installer.nsh'
  }
};
