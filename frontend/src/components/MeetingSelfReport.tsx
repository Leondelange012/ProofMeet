/**
 * MeetingSelfReport
 *
 * Lets a participant record what a meeting was about after attending: the
 * topic or speaker, and what they took from it.
 *
 * Optional and display-only. This NEVER affects compliance scoring - it is
 * unverifiable free text, and treating it as evidence would overstate what we
 * can prove. Its value is behavioural: it makes passively leaving Zoom running
 * in the background effortful, and gives a court representative something
 * concrete to follow up on.
 *
 * Captured after the meeting rather than on leaving, because attendance
 * records are finalized by Zoom webhooks and there is no "I am leaving" moment
 * in the UI.
 */
import React, { useState } from 'react';
import {
  Box,
  Button,
  Collapse,
  TextField,
  Typography,
  Alert,
} from '@mui/material';
import { EditNote, Check } from '@mui/icons-material';
import axios from 'axios';

const API_BASE_URL =
  (import.meta as any).env?.VITE_API_BASE_URL ||
  'https://proofmeet-backend-production.up.railway.app/api';

interface Props {
  attendanceId: string;
  /** Auth token, passed in from the auth store like CourtCardViewer does. */
  token: string;
  meetingTopic?: string | null;
  participantReflection?: string | null;
  /** Called after a successful save so the parent can refresh. */
  onSaved?: () => void;
}

const MeetingSelfReport: React.FC<Props> = ({
  attendanceId,
  token,
  meetingTopic,
  participantReflection,
  onSaved,
}) => {
  const alreadyAnswered = Boolean(meetingTopic || participantReflection);

  const [open, setOpen] = useState(false);
  const [topic, setTopic] = useState(meetingTopic || '');
  const [reflection, setReflection] = useState(participantReflection || '');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');

  const save = async () => {
    setError('');
    if (!topic.trim() && !reflection.trim()) {
      setError('Add a topic/speaker or a takeaway, or just skip this.');
      return;
    }
    setSaving(true);
    try {
      await axios.post(
        `${API_BASE_URL}/participant/attendance/${attendanceId}/self-report`,
        {
          meetingTopic: topic.trim() || undefined,
          participantReflection: reflection.trim() || undefined,
        },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setSaved(true);
      setOpen(false);
      onSaved?.();
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not save. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  // Once answered, show it back rather than nagging.
  if ((alreadyAnswered || saved) && !open) {
    return (
      <Box sx={{ mt: 2, pt: 2, borderTop: '1px solid', borderColor: 'divider' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mb: 0.5 }}>
          <Check sx={{ fontSize: 16, color: 'success.main' }} />
          <Typography variant="caption" color="text.secondary">
            Your notes on this meeting
          </Typography>
        </Box>
        {(topic || meetingTopic) && (
          <Typography variant="body2">
            <strong>Topic/Speaker:</strong> {topic || meetingTopic}
          </Typography>
        )}
        {(reflection || participantReflection) && (
          <Typography variant="body2">
            <strong>Takeaway:</strong> {reflection || participantReflection}
          </Typography>
        )}
        <Button size="small" onClick={() => setOpen(true)} sx={{ mt: 0.5, px: 0 }}>
          Edit
        </Button>
      </Box>
    );
  }

  return (
    <Box sx={{ mt: 2, pt: 2, borderTop: '1px solid', borderColor: 'divider' }}>
      {!open ? (
        <Button
          size="small"
          startIcon={<EditNote />}
          onClick={() => setOpen(true)}
          sx={{ px: 0 }}
        >
          Add notes about this meeting (optional)
        </Button>
      ) : null}

      <Collapse in={open}>
        <Typography variant="caption" color="text.secondary" display="block" sx={{ mb: 1 }}>
          Optional. This is not required for your court card, and it does not
          affect your compliance status.
        </Typography>

        {error && (
          <Alert severity="warning" sx={{ mb: 1 }}>
            {error}
          </Alert>
        )}

        <TextField
          fullWidth
          size="small"
          label="What was the topic, or who was the speaker?"
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
          inputProps={{ maxLength: 500 }}
          sx={{ mb: 1.5 }}
        />
        <TextField
          fullWidth
          size="small"
          multiline
          minRows={2}
          label="What did you get from this meeting?"
          value={reflection}
          onChange={(e) => setReflection(e.target.value)}
          inputProps={{ maxLength: 2000 }}
          sx={{ mb: 1.5 }}
        />

        <Box sx={{ display: 'flex', gap: 1 }}>
          <Button variant="contained" size="small" onClick={save} disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </Button>
          {/* An explicit, non-punitive way out - this must never feel mandatory. */}
          <Button size="small" onClick={() => { setOpen(false); setError(''); }} disabled={saving}>
            Skip
          </Button>
        </Box>
      </Collapse>
    </Box>
  );
};

export default MeetingSelfReport;
