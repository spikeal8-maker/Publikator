import assert from 'node:assert/strict';
import { previewAccess } from '../dist/preview-access.js';
const profile={profileCurrent:true,lastCheckStatus:'SUCCESS',semantic:{publicationReadiness:{
  TEXT:{state:'READY',remediationCodes:[]},
  CAROUSEL:{state:'SETUP_REQUIRED',reason:'hidden provider data',remediationCodes:['VK_USER_CREDENTIAL_REQUIRED']}
}}};
const access=previewAccess(profile,'CAROUSEL');
assert.equal(access.code,'VK_USER_CREDENTIAL_REQUIRED');
assert.match(access.message,/пользовательский ключ/);
assert.ok(!JSON.stringify(access).includes('hidden provider'));
assert.equal(previewAccess(profile,'TEXT').state,'READY');
assert.equal(previewAccess({...profile,profileCurrent:false},'TEXT').state,'UNKNOWN');
assert.equal(previewAccess({...profile,lastCheckStatus:'UNAVAILABLE'},'TEXT').state,'UNAVAILABLE');
assert.equal(previewAccess({...profile,lastCheckStatus:'INVALID'},'TEXT').state,'BLOCKED');
