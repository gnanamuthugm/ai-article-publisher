import { NextRequest, NextResponse } from 'next/server';
import {
  classifySpeech,
  dispatchPublishApproved,
  getApprovalByDate,
  getApprovalHints,
  getApprovalPhrase,
  getISTDate,
  updateApproval,
  type PublishApprovalRow,
} from '@/lib/approvals';
import {
  TWILIO_LANGUAGE,
  TWILIO_VOICE,
  createWebhookToken,
  escapeXml,
  getPublicOrigin,
  getRequestUrl,
  getTwilioAuthToken,
  getWebhookSecret,
  isValidTwilioSignature,
  isValidWebhookToken,
  parseFormParams,
  sayAndHangup,
  xmlResponse,
} from '@/lib/twilio';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown error';
}

/**
 * POST /api/twilio/collect?date=YYYY-MM-DD&round=1|2
 *
 * Twilio <Gather input="speech"> action URL.
 * Validates X-Twilio-Signature, matches the spoken phrase:
 *   - exact approval phrase      -> approved + GitHub repository_dispatch
 *   - "cancel" / "reject"        -> rejected (no more retries today)
 *   - anything else / no speech  -> reprompt once (round 1), then end this attempt
 *
 * No DTMF/keypress handling exists here — phrase-only approval.
 */
export async function POST(request: NextRequest) {
  const authToken = getTwilioAuthToken();
  if (!authToken) {
    console.error('Twilio collect webhook: TWILIO_AUTH_TOKEN is not configured');
    return xmlResponse(sayAndHangup('Sorry, this service is not configured.'), 500);
  }

  const url = getRequestUrl(request);
  const params = await parseFormParams(request);
  const signature = request.headers.get('x-twilio-signature');
  const date = request.nextUrl.searchParams.get('date') || getISTDate();
  const webhookSecret = getWebhookSecret();
  const token = request.nextUrl.searchParams.get('t');
  const tokenValid = webhookSecret
    ? isValidWebhookToken(webhookSecret, 'collect', date, token)
    : false;
  const signatureValid = isValidTwilioSignature({ authToken, signature, url, params });

  if (!signatureValid && !tokenValid) {
    console.warn('Twilio collect webhook: invalid signature and invalid URL token');
    try {
      const rejected = await getApprovalByDate(date);
      if (rejected) {
        await updateApproval(rejected.id, {
          last_error: `collect_webhook_rejected (url=${url.slice(0, 160)})`,
        });
      }
    } catch {
      // best effort only
    }
    return new NextResponse('Forbidden', { status: 403 });
  }

  const round = request.nextUrl.searchParams.get('round') === '2' ? 2 : 1;
  const speech = (params.SpeechResult || '').trim();

  let row: PublishApprovalRow | null;
  try {
    row = await getApprovalByDate(date);
  } catch (error) {
    console.error('Twilio collect webhook: store error:', errorMessage(error));
    return xmlResponse(sayAndHangup('Sorry, I could not check the approval request. Goodbye.'));
  }

  if (!row) {
    return xmlResponse(sayAndHangup('No approval request was found for today. Goodbye.'));
  }
  if (row.status === 'approved' || row.status === 'rejected' || row.status === 'expired') {
    return xmlResponse(sayAndHangup('This approval request has already been handled. Goodbye.'));
  }

  const verdict = speech ? classifySpeech(speech) : null;

  if (verdict === 'approved') {
    let updated: PublishApprovalRow;
    try {
      updated = await updateApproval(row.id, {
        status: 'approved',
        approved_at: new Date().toISOString(),
        matched_phrase: speech.slice(0, 200),
      });
    } catch (error) {
      console.error('Twilio collect webhook: failed to save approval:', errorMessage(error));
      return xmlResponse(sayAndHangup('Sorry, I could not save the approval. Goodbye.'));
    }

    let reply = `Approved. Publishing today's article to LinkedIn now. Goodbye.`;
    try {
      await dispatchPublishApproved({
        date: updated.date,
        approvalId: updated.id,
        isTest: updated.is_test,
      });
      await updateApproval(updated.id, {
        dispatched_at: new Date().toISOString(),
        last_error: null,
      });
    } catch (error) {
      const message = errorMessage(error);
      console.error('Twilio collect webhook: repository_dispatch failed:', message);
      await updateApproval(updated.id, { last_error: message.slice(0, 300) }).catch(() => undefined);
      reply =
        'Approved. The publishing trigger failed, but I will retry it automatically. Goodbye.';
    }
    return xmlResponse(sayAndHangup(reply));
  }

  if (verdict === 'rejected') {
    try {
      await updateApproval(row.id, {
        status: 'rejected',
        matched_phrase: speech.slice(0, 200),
        last_error: null,
      });
    } catch (error) {
      console.error('Twilio collect webhook: failed to save rejection:', errorMessage(error));
      return xmlResponse(sayAndHangup('Sorry, I could not save the rejection. Goodbye.'));
    }
    return xmlResponse(sayAndHangup(`Cancelled. Today's article will not be published. Goodbye.`));
  }

  // No match (silence, wrong phrase, or keypress-only input).
  if (round === 1) {
    try {
      await updateApproval(row.id, {
        last_error: `speech_round1_miss:${speech.slice(0, 80) || '(empty)'}`,
      });
    } catch {
      // best effort only
    }
    const origin = getPublicOrigin(request);
    const collectToken = webhookSecret
      ? createWebhookToken(webhookSecret, 'collect', date)
      : '';
    const collectUrl = `${origin}/api/twilio/collect?date=${encodeURIComponent(date)}&round=2&t=${collectToken}`;
    const phrase = escapeXml(getApprovalPhrase());
    const hints = escapeXml(getApprovalHints());
    const voice = `voice="${TWILIO_VOICE}" language="${TWILIO_LANGUAGE}"`;
    const gatherAttrs = `input="speech" language="${TWILIO_LANGUAGE}" speechModel="phone_call" speechTimeout="auto" timeout="8" hints="${hints}"`;
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Gather ${gatherAttrs} action="${escapeXml(collectUrl)}" method="POST">
    <Say ${voice}>I did not catch that. Say ${phrase}, to approve. Or say cancel, to reject.</Say>
  </Gather>
  <Say ${voice}>No valid response received. Goodbye.</Say>
  <Hangup/>
</Response>`;
    return xmlResponse(xml);
  }

  // Second miss: this call attempt fails; the next scheduled call will retry.
  try {
    await updateApproval(row.id, {
      last_error: `speech_not_matched:${speech.slice(0, 80) || '(empty)'}`,
    });
  } catch {
    // best effort
  }
  return xmlResponse(sayAndHangup('Not approved. Goodbye.'));
}
