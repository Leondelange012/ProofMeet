/**
 * WebcamBookendCapture
 *
 * Optional photographic verification, captured at the START and END of a
 * meeting - "bookend" capture.
 *
 * Why bookends rather than continuous capture: Zoom holds the camera
 * exclusively while a meeting is running, so ProofMeet cannot take frames
 * mid-meeting without the Zoom Meeting SDK. The camera is provably free
 * before joining and after leaving.
 *
 * This component must never overstate what it produces. Two photographs
 * evidence presence at the start and the end. They do NOT prove continuous
 * attendance, and every surface that shows them says so.
 *
 * Consent is explicit, recorded server-side, and refusable without penalty.
 * These participants are under court compulsion; consent that cannot be
 * refused is not consent.
 */
import React, { useState, useRef, useEffect } from 'react';
import {
  Box,
  Button,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Typography,
  Alert,
  CircularProgress,
  Chip,
} from '@mui/material';
import { PhotoCamera, CheckCircle, Block } from '@mui/icons-material';
import axios from 'axios';

const API_BASE_URL =
  (import.meta as any).env?.VITE_API_BASE_URL ||
  'https://proofmeet-backend-production.up.railway.app/api';

interface Props {
  attendanceId: string;
  token: string;
  /** START before joining, END after leaving. */
  position: 'START' | 'END';
  /** Already consented for this record, so skip the notice. */
  alreadyConsented?: boolean;
  onDone?: (outcome: 'captured' | 'declined' | 'failed') => void;
}

const PRIVACY_SUMMARY = [
  'Two photographs are taken: one before you join, one after you leave.',
  'They are stored securely and are NOT shown on dashboards.',
  'Only your Court Representative can retrieve them, and only if your attendance is questioned.',
  'They are deleted automatically after 30 days.',
  'They show you were present at the start and end - not that you stayed throughout.',
  'Declining is free of penalty. Your attendance is still recorded.',
];

const WebcamBookendCapture: React.FC<Props> = ({
  attendanceId,
  token,
  position,
  alreadyConsented,
  onDone,
}) => {
  const [open, setOpen] = useState(false);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [outcome, setOutcome] = useState<'captured' | 'declined' | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  const headers = { Authorization: `Bearer ${token}` };

  // Always release the camera. Leaving it held would block Zoom from using
  // it, which is the exact problem that caused webcam capture to be disabled
  // in the first place.
  const stopCamera = () => {
    stream?.getTracks().forEach((t) => t.stop());
    setStream(null);
  };
  useEffect(() => () => stopCamera(), [stream]);

  const startCamera = async () => {
    setError('');
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      setStream(s);
      if (videoRef.current) videoRef.current.srcObject = s;
    } catch (e: any) {
      setError(
        e?.name === 'NotAllowedError'
          ? 'Camera permission was denied. You can continue without photo verification.'
          : e?.name === 'NotReadableError'
          ? 'Your camera is in use by another app (probably Zoom). Close it, or continue without photo verification.'
          : 'Could not access the camera. You can continue without photo verification.'
      );
    }
  };

  const recordConsent = async (granted: boolean) => {
    await axios.post(
      `${API_BASE_URL}/participant/attendance/${attendanceId}/webcam-consent`,
      { granted },
      { headers }
    );
  };

  const decline = async () => {
    setBusy(true);
    try {
      await recordConsent(false);
      stopCamera();
      setOutcome('declined');
      setOpen(false);
      onDone?.('declined');
    } catch {
      setError('Could not record your choice. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const capture = async () => {
    if (!videoRef.current || !stream) return;
    setBusy(true);
    setError('');
    try {
      const video = videoRef.current;
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth || 640;
      canvas.height = video.videoHeight || 480;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('no canvas context');
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const photoData = canvas.toDataURL('image/jpeg', 0.7);

      if (!alreadyConsented) await recordConsent(true);

      await axios.post(
        `${API_BASE_URL}/participant/attendance/${attendanceId}/snapshot`,
        {
          photoData,
          position,
          // Honest about capability: no face detection runs client-side yet,
          // so this is not asserted. The backend defaults it to false rather
          // than claiming a detection that never happened.
          metadata: { width: canvas.width, height: canvas.height, format: 'image/jpeg' },
        },
        { headers }
      );

      stopCamera();
      setOutcome('captured');
      setOpen(false);
      onDone?.('captured');
    } catch (e: any) {
      setError(e?.response?.data?.error || 'Could not save the photo. Please try again.');
      onDone?.('failed');
    } finally {
      setBusy(false);
    }
  };

  const close = () => {
    stopCamera();
    setOpen(false);
  };

  if (outcome === 'captured') {
    return (
      <Chip icon={<CheckCircle />} color="success" size="small" label={`Photo verified (${position === 'START' ? 'start' : 'end'})`} />
    );
  }
  if (outcome === 'declined') {
    return <Chip icon={<Block />} size="small" variant="outlined" label="Photo verification declined" />;
  }

  return (
    <>
      <Button
        size="small"
        startIcon={<PhotoCamera />}
        onClick={() => {
          setOpen(true);
          startCamera();
        }}
      >
        {position === 'START' ? 'Verify with a photo before joining' : 'Verify with a photo'}
      </Button>

      <Dialog open={open} onClose={close} maxWidth="sm" fullWidth>
        <DialogTitle>Photo verification (optional)</DialogTitle>
        <DialogContent>
          <Alert severity="info" sx={{ mb: 2 }}>
            This is optional. Declining does not affect your attendance record.
          </Alert>

          <Box
            component="ul"
            sx={{ pl: 2.5, mb: 2, '& li': { mb: 0.5, fontSize: '0.85rem', color: 'text.secondary' } }}
          >
            {PRIVACY_SUMMARY.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </Box>

          {error && (
            <Alert severity="warning" sx={{ mb: 2 }}>
              {error}
            </Alert>
          )}

          <Box
            sx={{
              bgcolor: 'black',
              borderRadius: 1,
              overflow: 'hidden',
              display: 'flex',
              justifyContent: 'center',
              minHeight: 200,
              alignItems: 'center',
            }}
          >
            {stream ? (
              <video ref={videoRef} autoPlay playsInline muted style={{ width: '100%', maxHeight: 320 }} />
            ) : (
              <Typography variant="body2" sx={{ color: 'grey.500' }}>
                {error ? 'Camera unavailable' : 'Starting camera…'}
              </Typography>
            )}
          </Box>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={decline} disabled={busy}>
            No thanks
          </Button>
          <Button onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button variant="contained" onClick={capture} disabled={busy || !stream}>
            {busy ? <CircularProgress size={20} /> : 'Take photo'}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
};

export default WebcamBookendCapture;
