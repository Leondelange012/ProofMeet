/**
 * Plain-language label for an attendance record's verification method.
 *
 * The raw enum value is meaningless to a court representative or a member of
 * the public reading a verification page, and the distinction between
 * Zoom-confirmed and self-reported attendance is exactly what they need to
 * weigh the record. Mirrors verificationMethodLabel() in the backend's
 * pdfGenerator so the PDF and the screens agree.
 */
export function verificationMethodLabel(method: string | null | undefined): string {
  switch (method) {
    case 'ZOOM_WEBHOOK':
      return 'Zoom-verified (join and leave times confirmed by Zoom)';
    case 'BOTH':
      return 'Zoom-verified, corroborated by activity monitoring';
    case 'SCREEN_ACTIVITY':
      return 'Self-reported, with activity monitoring';
    case 'WEBCAM':
      return 'Webcam verified';
    default:
      return 'Not recorded';
  }
}
