// Offline provenance checks for the 8 December research sample.
const fs = require('node:fs/promises');
const path = require('node:path');
const { validateCredentials } = require('../dist-main/c2pa-service.js');
const output = 'D:\\KalDrishti\\model_testing_and_scoring\\reports\\music_test_20261208';
(async () => {
  const input = JSON.parse(await fs.readFile(path.join(output, 'approach5_external.json'), 'utf8'));
  const results = [];
  for (const image of input.records) {
    try {
      const r = await validateCredentials(image.path, 'application/octet-stream');
      results.push({sha256:image.sha256, state:r.state, summary:r.summary, signature:r.signatureStatus,
        binding:r.assetBindingStatus, trust:r.signerTrustStatus, timestamp:r.timestampStatus,
        generatorSummary:r.generatorSummary, origin:r.origin, limitations:r.limitations});
      console.log(image.name, r.state, r.signatureStatus, r.assetBindingStatus, r.signerTrustStatus);
    } catch (e) {
      results.push({sha256:image.sha256,state:'failed',summary:String(e)});
      console.log(image.name, 'failed', String(e));
    }
  }
  await fs.writeFile(path.join(output, 'credentials.json'), JSON.stringify(results, null, 2));
})().catch(e => { console.error(e); process.exitCode = 1; });
