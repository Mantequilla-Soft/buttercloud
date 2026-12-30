// Lists storage nodes the app would refuse to connect to because their address is
// private and not allowlisted. Exits 1 if there are any. update.sh runs this before
// restarting, so an upgrade can't cut off a node that is internal on purpose.
import '../src/config.js';
import { connectDB, disconnectDB, getDB } from '../src/db/index.js';
import { validateNodeEndpoint } from '../src/services/nodeEndpoint.js';

await connectDB();
let blocked = 0;
try {
  const nodes = await getDB().collection('storage_nodes').find({ status: { $ne: 'retired' } }).toArray();
  for (const node of nodes) {
    const problem = await validateNodeEndpoint(node.endpoint);
    if (!problem) continue;
    blocked++;
    console.log(`  ${node.name}: ${node.endpoint} - ${problem}`);
  }
} finally {
  await disconnectDB();
}
process.exit(blocked ? 1 : 0);
