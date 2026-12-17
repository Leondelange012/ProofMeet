/**
 * ForgotPasswordPage
 *
 * Until 2026-12-17 there was no password reset at all. Both founders were
 * locked out of their own accounts within minutes of the first test session,
 * and recovery meant editing the database by hand. A locked-out tester simply
 * stops testing.
 *
 * The success message is deliberately identical whether or not the account
 * exists - see the forgot-password endpoint for why.
 */
import React, { useState } from 'react';
import {
  Container,
  Box,
  Card,
  CardContent,
  Typography,
  TextField,
  Button,
  Alert,
  Link as MuiLink,
  CircularProgress,
} from '@mui/material';
import { Link } from 'react-router-dom';
import { LockReset } from '@mui/icons-material';
import axios from 'axios';

const API_BASE_URL =
  (import.meta as any).env?.VITE_API_BASE_URL ||
  'https://proofmeet-backend-production.up.railway.app/api';

const ForgotPasswordPage: React.FC = () => {
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      await axios.post(`${API_BASE_URL}/auth/forgot-password`, { email });
      setSent(true);
    } catch {
      // The endpoint answers generically even on failure, so anything
      // reaching here is a transport problem rather than a rejected address.
      setError('Could not reach the server. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Container maxWidth="sm">
      <Box sx={{ mt: 8, mb: 4 }}>
        <Card>
          <CardContent sx={{ p: 4 }}>
            <Box sx={{ textAlign: 'center', mb: 3 }}>
              <LockReset sx={{ fontSize: 60, color: 'primary.main', mb: 1 }} />
              <Typography variant="h5" gutterBottom>
                Reset your password
              </Typography>
            </Box>

            {sent ? (
              <>
                <Alert severity="success" sx={{ mb: 2 }}>
                  If an account exists for that email, a reset link has been sent.
                  Check your inbox, including spam.
                </Alert>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                  The link expires in 1 hour and can only be used once.
                </Typography>
                <Button fullWidth component={Link} to="/login">
                  Back to sign in
                </Button>
              </>
            ) : (
              <form onSubmit={submit}>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                  Enter the email address you registered with and we'll send you a
                  link to choose a new password.
                </Typography>

                {error && (
                  <Alert severity="error" sx={{ mb: 2 }}>
                    {error}
                  </Alert>
                )}

                <TextField
                  fullWidth
                  required
                  autoFocus
                  type="email"
                  label="Email address"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  margin="normal"
                />

                <Button
                  fullWidth
                  type="submit"
                  variant="contained"
                  size="large"
                  disabled={loading}
                  sx={{ mt: 2 }}
                >
                  {loading ? <CircularProgress size={22} /> : 'Send reset link'}
                </Button>

                <Box sx={{ textAlign: 'center', mt: 2 }}>
                  <MuiLink component={Link} to="/login" variant="body2">
                    Back to sign in
                  </MuiLink>
                </Box>
              </form>
            )}
          </CardContent>
        </Card>
      </Box>
    </Container>
  );
};

export default ForgotPasswordPage;
