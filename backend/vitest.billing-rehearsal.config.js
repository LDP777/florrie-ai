import { fileURLToPath } from 'node:url';
export default {root:fileURLToPath(new URL('.',import.meta.url)),test:{include:['tests/integration/live-billing-rehearsal.test.js'],environment:'node',globals:false,testTimeout:240000,hookTimeout:90000,fileParallelism:false}};
