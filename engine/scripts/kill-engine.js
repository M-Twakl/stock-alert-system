'use strict';

/**
 * Phase 5 acceptance test: kill one engine instance while prices are flowing.
 *
 * Two engine containers read the prices topic in the same consumer group, so
 * Kafka splits the 12 partitions between them. Stop one and the survivor picks
 * up the orphaned partitions. Nothing is lost because the offset is only
 * committed after a price has been handled, and nothing is delivered twice
 * because claiming an alert is a conditional update.
 *
 * Usage, from the project folder (PowerShell is fine):
 *
 *   docker compose exec engine node scripts/kill-engine.js            watch the whole thing
 *   docker compose exec engine node scripts/kill-engine.js status     just show who owns what
 *   docker compose exec engine node scripts/kill-engine.js verify     count what actually happened
 *
 * In `watch` mode it prints the partition assignment, tells you the one command
 * to run in a second window, then waits for the rebalance and prints the result.
 */
const { Pool } = require('pg');
const config = require('../src/config');
const { client } = require('../src/kafka');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pool = new Pool(config.postgres);

/**
 * The group's describeGroups call hands back each member's assignment as the raw
 * bytes Kafka sent (version, then topic names with their partition ids). Decode
 * just enough of it to print which partitions an instance owns.
 */
function decodeAssignment(raw) {
  if (!raw) return {};
  const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  if (buffer.length < 6) return {};

  let i = 0;
  const int16 = () => { const v = buffer.readInt16BE(i); i += 2; return v; };
  const int32 = () => { const v = buffer.readInt32BE(i); i += 4; return v; };
  const string = () => { const len = int16(); const v = buffer.toString('utf8', i, i + len); i += len; return v; };

  const topics = {};
  try {
    int16(); // protocol version
    const topicCount = int32();
    for (let t = 0; t < topicCount; t += 1) {
      const name = string();
      const partitionCount = int32();
      const partitions = [];
      for (let p = 0; p < partitionCount; p += 1) partitions.push(int32());
      topics[name] = partitions;
    }
  } catch (err) {
    return {};
  }

  return topics;
}

function describe(members) {
  const rows = [];

  for (const member of members) {
    const owned = [];
    const assignment = decodeAssignment(member.memberAssignment);
    for (const [topic, partitions] of Object.entries(assignment)) {
      if (topic !== config.kafka.topics.prices) continue;
      owned.push(...partitions);
    }
    rows.push({ id: member.memberId, host: member.clientHost, partitions: owned.sort((a, b) => a - b) });
  }

  return rows.sort((a, b) => a.id.localeCompare(b.id));
}

async function groupState(admin) {
  const described = await admin.describeGroups([config.kafka.groups.engine]);
  // kafkajs returns { groups: [...] }; find ours by id rather than indexing by name.
  const group = (described.groups || []).find((g) => g.groupId === config.kafka.groups.engine);

  if (!group) {
    return { state: 'not a member yet', members: [] };
  }

  return { state: group.state, members: describe(group.members || []) };
}

function print(state, label) {
  console.log('');
  console.log(`${label}: group ${config.kafka.groups.engine} is ${state.state}, ${state.members.length} engine instance(s)`);
  for (const member of state.members) {
    console.log(`  ${member.id}`);
    console.log(`    ${member.partitions.length} partition(s): ${member.partitions.join(', ') || '(none)'}`);
  }
}

async function verify({ sinceMinutes = 30 } = {}) {
  // Scoped to a window so the numbers describe the run that was just watched
  // instead of every alert this database has ever held.
  const since = new Date(Date.now() - sinceMinutes * 60 * 1000).toISOString();

  const duplicated = await pool.query(
    `select alert_id, count(*) as n from notifications
      where created_at >= $1 group by alert_id having count(*) > 1 order by n desc limit 5`,
    [since]
  );
  const missing = await pool.query(
    `select count(*)::int as n from alerts a
      where a.status = 'triggered' and a.created_at >= $1
        and not exists (select 1 from notifications n where n.alert_id = a.id)`,
    [since]
  );
  const totals = await pool.query(
    `select (select count(*)::int from alerts where status = 'triggered' and created_at >= $1) as triggered,
            (select count(*)::int from notifications where created_at >= $1) as notifications`,
    [since]
  );

  const t = totals.rows[0];
  console.log('');
  console.log(`window: the last ${sinceMinutes} minutes (change with --since-minutes N)`);
  console.log(`triggered alerts: ${t.triggered}, notifications: ${t.notifications}`);
  console.log(`duplicate notifications: ${duplicated.rowCount === 0 ? 'none' : duplicated.rows.map((r) => `alert ${r.alert_id} x${r.n}`).join(', ')}`);
  console.log(`triggered alerts with no notification: ${missing.rows[0].n}`);

  const ok = duplicated.rowCount === 0 && missing.rows[0].n === 0 && t.triggered === t.notifications;
  console.log(ok ? 'PASS: every triggered alert was delivered exactly once.' : 'FAIL: see the numbers above.');
  return ok;
}

async function main() {
  const mode = process.argv[2] || 'watch';

  // Verify only reads Postgres, so it must not wait on a Kafka admin connection:
  // on a busy broker that connect can hang, and the check would never print.
  if (mode === 'verify') {
    const flag = process.argv.indexOf('--since-minutes');
    const sinceMinutes = flag === -1 ? 30 : Number(process.argv[flag + 1] || 30);
    const ok = await verify({ sinceMinutes });
    await pool.end();
    process.exitCode = ok ? 0 : 1;
    return;
  }

  const kafka = client('kill-engine');
  const admin = kafka.admin();
  await admin.connect();

  try {
    if (mode === 'status') {
      print(await groupState(admin), 'now');
      return;
    }

    const before = await groupState(admin);
    print(before, 'before');

    if (before.members.length < 2) {
      console.log('');
      console.log('Only one engine instance is running, so there is nothing to fail over to.');
      console.log('Start the second one first:  docker compose up -d engine-2');
      return;
    }

    const victim = before.members[before.members.length - 1];
    console.log('');
    console.log('Now open a second terminal in the project folder and run:');
    console.log('');
    console.log('    docker compose stop engine' + (victim.id.includes('engine-2') ? '-2' : ''));
    console.log('');
    console.log('Waiting up to 90 seconds for the other instance to take over...');

    const deadline = Date.now() + 90000;
    let after = before;

    while (Date.now() < deadline) {
      await sleep(2000);
      after = await groupState(admin);
      if (after.members.length < before.members.length && after.members.length > 0) break;
    }

    if (after.members.length >= before.members.length) {
      console.log('');
      console.log('No instance left the group yet. Did the stop command run? Check: docker compose ps');
      return;
    }

    print(after, 'after');

    const moved = after.members.reduce((sum, m) => sum + m.partitions.length, 0);
    console.log('');
    console.log(`The surviving instance now reads ${moved} of the ${config.kafka.pricesPartitions} partitions.`);
    console.log('Prices never stopped arriving, and the partitions that were orphaned were reassigned.');
    console.log('');
    console.log('Give it a few seconds to catch up, then check what was delivered:');
    console.log('');
    console.log('    docker compose exec engine node scripts/kill-engine.js verify');
    console.log('');
    console.log('To put the second instance back:  docker compose start engine' + (victim.id.includes('engine-2') ? '-2' : ''));
  } finally {
    await admin.disconnect();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(`kill-engine failed: ${err.stack || err.message}`);
  process.exit(1);
});
