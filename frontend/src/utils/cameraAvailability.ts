/**
 * Camera availability probe.
 *
 * ProofMeet's video verification is blocked on one unanswered question: can a
 * browser open the camera while Zoom is already using it?
 *
 * The answer decides the whole roadmap. If the camera can be shared,
 * continuous photographic verification is roughly a day's work and covers
 * externally hosted meetings - which is where real attendance happens. If it
 * cannot, continuous capture requires the Zoom Meeting SDK, which for
 * external meetings needs every participant to hold a Zoom account and
 * complete an OAuth consent flow.
 *
 * It had been assumed uncheckable without asking a tester to run a manual
 * experiment mid-meeting and report back. This probes it automatically
 * instead: a silent, sub-second camera open during a meeting, immediately
 * released, recording only the OUTCOME. No frame is captured, nothing is
 * stored, and it runs regardless of photo-verification consent because it
 * produces no image.
 *
 * Browser behaviour here is genuinely platform-dependent - Windows exposes a
 * frame server that can allow concurrent readers, macOS differs, and some
 * camera drivers take exclusive control - so this collects real data from
 * real machines rather than relying on a general claim.
 */

export type CameraAvailability =
  | 'AVAILABLE' // opened successfully while another app may be using it
  | 'IN_USE' // another application holds the camera exclusively
  | 'DENIED' // user or policy refused permission
  | 'NO_CAMERA' // no capture device present
  | 'UNSUPPORTED' // browser cannot do this at all
  | 'ERROR';

export interface CameraProbeResult {
  availability: CameraAvailability;
  detail?: string;
  at: string;
}

/**
 * Open the camera briefly and release it, reporting only whether it could be
 * opened. Never retains the stream.
 */
export async function probeCameraAvailability(): Promise<CameraProbeResult> {
  const at = new Date().toISOString();

  if (!navigator.mediaDevices?.getUserMedia) {
    return { availability: 'UNSUPPORTED', detail: 'getUserMedia unavailable', at };
  }

  let stream: MediaStream | null = null;
  try {
    // Lowest plausible resolution: this is a can-we-open check, not a capture,
    // and a small request is least likely to be refused for resource reasons.
    stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 320 }, height: { ideal: 240 } },
      audio: false,
    });
    return { availability: 'AVAILABLE', at };
  } catch (e: any) {
    const name = e?.name || 'UnknownError';
    switch (name) {
      case 'NotReadableError':
      case 'TrackStartError':
        // The camera exists and permission was granted, but something else
        // holds it. This is the answer that rules out browser-side
        // continuous capture during a Zoom meeting.
        return { availability: 'IN_USE', detail: name, at };
      case 'NotAllowedError':
      case 'SecurityError':
        return { availability: 'DENIED', detail: name, at };
      case 'NotFoundError':
      case 'DevicesNotFoundError':
        return { availability: 'NO_CAMERA', detail: name, at };
      default:
        return { availability: 'ERROR', detail: `${name}: ${e?.message || ''}`.trim(), at };
    }
  } finally {
    // Release immediately and unconditionally. Holding the camera open is the
    // precise behaviour that would break Zoom for the participant, which is
    // the thing this must never do.
    stream?.getTracks().forEach((t) => t.stop());
  }
}
