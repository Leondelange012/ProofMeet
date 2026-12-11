/**
 * ReportProblemButton
 *
 * A floating "Report a problem" control on every authenticated page.
 *
 * The field guide previously told testers to send an email. Most bug reports
 * die that way, and the ones that arrive lack the context needed to act on
 * them - which page, which account, what time, which build. This assembles
 * all of that automatically so the tester only writes what went wrong.
 *
 * Offers BOTH a mailto: link and a copy-to-clipboard fallback with the
 * address shown in plain text. The fallback is not optional: a tester on
 * mobile without a configured mail client is dead-ended by a bare mailto:,
 * and that is often exactly the tester who hit the bug worth hearing about.
 */
import React, { useState } from 'react';
import {
  Fab,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  Button,
  Typography,
  Box,
  Tooltip,
  Alert,
} from '@mui/material';
import { BugReport, ContentCopy, Email } from '@mui/icons-material';
import { useAuthStoreV2 } from '@/hooks/useAuthStore-v2';

const SUPPORT_EMAIL = 'leondelange001@gmail.com';

const ReportProblemButton: React.FC = () => {
  const { user } = useAuthStoreV2();
  const [open, setOpen] = useState(false);
  const [description, setDescription] = useState('');
  const [copied, setCopied] = useState(false);

  // Only offer this to signed-in users: the context below is what makes a
  // report actionable, and an anonymous report has none of it.
  if (!user) return null;

  const context = [
    `Page: ${window.location.pathname}`,
    `URL: ${window.location.href}`,
    `Account: ${user.email}`,
    `Role: ${user.userType}`,
    `Time: ${new Date().toISOString()}`,
    `Browser: ${navigator.userAgent}`,
  ].join('\n');

  const body = `What went wrong:\n${description || '(describe the problem here)'}\n\n---\nContext (automatically added - please keep):\n${context}`;
  const subject = `ProofMeet problem report - ${window.location.pathname}`;

  const mailtoHref = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

  const copyReport = async () => {
    try {
      await navigator.clipboard.writeText(`To: ${SUPPORT_EMAIL}\nSubject: ${subject}\n\n${body}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      // Clipboard needs a secure context and can be blocked by policy. The
      // text is selectable in the box below, so there is still a way through.
    }
  };

  const close = () => {
    setOpen(false);
    setCopied(false);
  };

  return (
    <>
      <Tooltip title="Report a problem">
        <Fab
          color="secondary"
          size="medium"
          aria-label="Report a problem"
          onClick={() => setOpen(true)}
          sx={{ position: 'fixed', bottom: 24, right: 24, zIndex: 1200 }}
        >
          <BugReport />
        </Fab>
      </Tooltip>

      <Dialog open={open} onClose={close} maxWidth="sm" fullWidth>
        <DialogTitle>Report a problem</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            Tell us what went wrong. Details about this page and your account
            are added automatically, so you don't need to describe them.
          </Typography>

          <TextField
            fullWidth
            multiline
            minRows={4}
            autoFocus
            label="What went wrong?"
            placeholder="e.g. I clicked Join on a meeting and nothing happened"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            sx={{ mb: 2 }}
          />

          {copied && (
            <Alert severity="success" sx={{ mb: 2 }}>
              Report copied. Paste it into an email to {SUPPORT_EMAIL}
            </Alert>
          )}

          <Typography variant="caption" color="text.secondary">
            Information that will be included:
          </Typography>
          <Box
            component="pre"
            sx={{
              mt: 0.5,
              p: 1.5,
              bgcolor: 'action.hover',
              borderRadius: 1,
              fontSize: '0.7rem',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-all',
              maxHeight: 140,
              overflow: 'auto',
            }}
          >
            {context}
          </Box>

          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 2 }}>
            If the email button doesn't work on your device, copy the report
            and send it to <strong>{SUPPORT_EMAIL}</strong>
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={close}>Cancel</Button>
          <Button startIcon={<ContentCopy />} onClick={copyReport}>
            Copy report
          </Button>
          <Button
            variant="contained"
            startIcon={<Email />}
            component="a"
            href={mailtoHref}
            onClick={() => setTimeout(close, 500)}
          >
            Open email
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
};

export default ReportProblemButton;
