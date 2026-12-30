/**
 * Verify that today's (IST) publish approval was really granted before publishing.
 *
 * Used by .github/workflows/publish-approved.yml after the GitHub
 * `publish-approved` repository_dispatch event (sent by /api/twilio/collect
 * once the spoken approval phrase matched).
 *
 * The repository_dispatch payload is NOT trusted on its own: this script reads
 * the Supabase `publish_approvals` row and requires
 *   - the row exists for the payload's approval_id
 *   - row.date === payload date === today's IST date (prevents replaying an old approval)
 *   - row.status === 'approved' with approved_at set
 *
 * Writes to $GITHUB_OUTPUT:
 *   approved=true
 *   test=true|false      (test approvals never publish for real)
 *   approval_id=<id>
 *
 * Required env: NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
 *               APPROVAL_ID, APPROVAL_DATE
 */

const fs = require('node:fs');

function getISTDate() {
  const ist = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().split('T')[0];
}

function fail(message) {
  console.error(`❌ ${message}`);
  process.exit(1);
}

async function main() {
  const supabaseUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim().replace(/\/$/, '');
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const approvalId = (process.env.APPROVAL_ID || '').trim();
  const approvalDate = (process.env.APPROVAL_DATE || '').trim();

  if (!supabaseUrl || !serviceKey) {
    fail('NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are not configured.');
  }
  if (!approvalId || !/^\d+$/.test(approvalId)) {
    fail(`Invalid or missing approval_id in repository_dispatch payload: "${approvalId}"`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(approvalDate)) {
    fail(`Invalid or missing date in repository_dispatch payload: "${approvalDate}"`);
  }

  const today = getISTDate();
  if (approvalDate !== today) {
    fail(`Approval date ${approvalDate} does not match today's IST date ${today} — refusing to publish.`);
  }

  const url =
    `${supabaseUrl}/rest/v1/publish_approvals` +
    `?id=eq.${encodeURIComponent(approvalId)}` +
    `&select=id,date,status,is_test,approved_at,dispatched_at`;

  const res = await fetch(url, {
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      Accept: 'application/json',
    },
    cache: 'no-store',
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    fail(`Could not read publish_approvals (HTTP ${res.status}): ${detail.slice(0, 200)}`);
  }

  const rows = await res.json();
  const row = Array.isArray(rows) ? rows[0] : null;
  if (!row) {
    fail(`No publish_approvals row found for approval_id=${approvalId}.`);
  }

  const rowDate = String(row.date || '').slice(0, 10);
  if (rowDate !== approvalDate || rowDate !== today) {
    fail(`Approval row date ${rowDate} does not match payload date ${approvalDate} / today ${today}.`);
  }
  if (row.status !== 'approved' || !row.approved_at) {
    fail(`Approval row ${row.id} is not approved (status=${row.status}). Refusing to publish.`);
  }

  const isTest = row.is_test === true;
  console.log(
    `✅ Approval verified: id=${row.id}, date=${rowDate}, status=${row.status}, ` +
      `approved_at=${row.approved_at}, test=${isTest}`
  );

  const outputFile = process.env.GITHUB_OUTPUT;
  if (outputFile) {
    fs.appendFileSync(
      outputFile,
      `approved=true\ntest=${isTest}\napproval_id=${row.id}\napproval_date=${rowDate}\n`
    );
  }
}

main().catch((error) => {
  fail(error && error.message ? error.message : String(error));
});
