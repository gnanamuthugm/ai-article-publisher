import { NextRequest, NextResponse } from 'next/server';
import {
  getApprovalByDate,
  getApprovalHints,
  getApprovalPhrase,
  getISTDate,
  updateApproval,
} from '@/lib/approvals';
import {
  TWILIO_LANGUAGE,
  TWILIO_VOICE,
  createWebhookToken,
  diagnoseTwilioSignature,
  escapeXml,
  getPublicOrigin,
  getRequestUrl,
  getTwilioAuthToken,
  getWebhookSecret,
  isValidTwilioSignature,
  isValidWebhookToken,
  sayAndHangup,
  xmlResponse,
} from '@/lib/twilio';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/twilio/voice?date=YYYY-MM-DD
 *
 * Twilio Voice webhook (TwiML). Validates X-Twilio-Signature and greets the
 * approver with a speech-only <Gather>. Keypress (DTMF) input is NOT accepted.
 */
export async function POST(request: NextRequest) {
  const authToken = getTwilioAuthToken();
  if (!authToken) {
    console.error('Twilio voice webhook: TWILIO_AUTH_TOKEN is not configured');
    return xmlResponse(sayAndHangup('Sorry, this service is not configured.'), 500);
  }

  const url = getRequestUrl(request);
  const rawBody = await request.text();
  const params: Record<string, string> = {};
  try {
    for (const [key, value] of new URLSearchParams(rawBody)) {
      if (params[key] === undefined) params[key] = value;
    }
  } catch {
    // malformed body -> empty params
  }
  const signature = request.headers.get('x-twilio-signature');
  const date = request.nextUrl.searchParams.get('date') || getISTDate();
  const webhookSecret = getWebhookSecret();
  const token = request.nextUrl.searchParams.get('t');
  const tokenValid = webhookSecret
    ? isValidWebhookToken(webhookSecret, 'voice', date, token)
    : false;
  const signatureValid = isValidTwilioSignature({ authToken, signature, url, params });

  if (!signatureValid && !tokenValid) {
    console.warn('Twilio voice webhook: invalid signature and invalid URL token');
    // Diagnostic breadcrumb (visible via /api/approvals/status): tells us the
    // webhook WAS reached from Twilio but signature validation rejected it.
    try {
      const rejected = await getApprovalByDate(date);
      if (rejected) {
        const diag = diagnoseTwilioSignature({ authToken, signature, url, rawBody, parsed: params });
        const headerKeys = [...request.headers.keys()].sort().join(',');
        await updateApproval(rejected.id, {
          last_error:
            `voice_webhook_rejected ${diag} sigLen=${(signature || '').length} ` +
            `hdrs=[${headerKeys.slice(0, 400)}] url=${url.slice(0, 160)}`,
        });
      }
    } catch {
      // best effort only
    }
    return new NextResponse('Forbidden', { status: 403 });
  }

  let row;
  try {
    row = await getApprovalByDate(date);
  } catch (error) {
    console.error('Twilio voice webhook: store error:', error instanceof Error ? error.message : error);
    return xmlResponse(sayAndHangup('Sorry, I could not check the approval request. Goodbye.'));
  }

  if (!row) {
    return xmlResponse(sayAndHangup('No approval request was found for today. Goodbye.'));
  }
  try {
    await updateApproval(row.id, {
      last_error: `voice_webhook_ok via=${signatureValid ? 'twilio_signature' : 'url_token'}`,
    });
  } catch {
    // best effort only
  }
  if (row.status === 'approved' || row.status === 'rejected' || row.status === 'expired') {
    return xmlResponse(sayAndHangup('This approval request has already been handled. Goodbye.'));
  }

  const origin = getPublicOrigin(request);
  if (!webhookSecret) {
    return xmlResponse(sayAndHangup('Sorry, this service is not configured. Goodbye.'), 500);
  }
  const collectToken = createWebhookToken(webhookSecret, 'collect', date);
  const collectUrl = `${origin}/api/twilio/collect?date=${encodeURIComponent(date)}&round=1&t=${collectToken}`;
  const phrase = escapeXml(getApprovalPhrase());
  const hints = escapeXml(getApprovalHints());
  const voice = `voice="${TWILIO_VOICE}" language="${TWILIO_LANGUAGE}"`;
  const gatherAttrs = `input="speech" language="${TWILIO_LANGUAGE}" speechModel="phone_call" speechTimeout="auto" timeout="8" hints="${hints}"`;

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say ${voice}>Hello. You have an article ready to publish to LinkedIn. Say ${phrase}, to approve. Or say cancel, to reject.</Say>
  <Gather ${gatherAttrs} action="${escapeXml(collectUrl)}" method="POST">
    <Say ${voice}>Please say ${phrase}, to approve. Or say cancel, to reject.</Say>
  </Gather>
  <Say ${voice}>We did not receive any response. Goodbye.</Say>
  <Hangup/>
</Response>`;

  return xmlResponse(xml);
}
