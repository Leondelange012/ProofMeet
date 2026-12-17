/**
 * ResetPasswordPage
 *
 * Consumes the token from a reset email and sets a new password. The token is
 * single-use and expires after an hour, so an expired or replayed link must
 * fail with an explanation and a way to request another - not a dead end,
 * which is what left testers stuck before any reset existed at all.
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
  InputAdornment,
  IconButton,
} from '@mui/material';
import { Link, useParams, useNavigate } from 'react-router-dom';
import { LockReset, Visibility, VisibilityOff } from '@mui/icons-material';
import axios from 'axios';

const API_BASE_URL =
  (import.meta as any).env?.VITE_API_BASE_URL ||
  'https://proofmeet-backend-production.up.railway.app/api';

const ResetPasswordPage: React.FC = () => {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (password.length < 8) {
      setError('Password must be at least 8 characters');
      return;
    }
    if (password !== confirm) {
      setError('The two passwords do not match');
      return;
    }

    setLoading(true);
    try {
      await axios.post(`${API_BASE_URL}/auth/reset-password`, { token, password });
      setDone(true);
      setTimeout(() => navigate('/login'), 2500);
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not reset your password. Please try again.');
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
              <Typography variant="h5">Choose a new password</Typography>
            </Box>

            {done ? (
              <Alert severity="success">
                Password updated. Taking you to sign in…
              </Alert>
            ) : (
              <form onSubmit={submit}>
                {error && (
                  <Alert severity="error" sx={{ mb: 2 }}>
                    {error}
                    {/* An expired or reused link is the common case, so always
                        offer the way forward rather than leaving them stuck. */}
                    <Box sx={{ mt: 1 }}>
                      <MuiLink component={Link} to="/forgot-password" variant="body2">
                        Request a new reset link
                      </MuiLink>
                    </Box>
                  </Alert>
                )}

                <TextField
                  fullWidth
                  required
                  autoFocus
                  type={show ? 'text' : 'password'}
                  label="New password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  margin="normal"
                  helperText="At least 8 characters"
                  InputProps={{
                    endAdornment: (
                      <InputAdornment position="end">
                        <IconButton onClick={() => setShow(!show)} edge="end">
                          {show ? <VisibilityOff /> : <Visibility />}
                        </IconButton>
                      </InputAdornment>
                    ),
                  }}
                />

                <TextField
                  fullWidth
                  required
                  type={show ? 'text' : 'password'}
                  label="Confirm new password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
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
                  {loading ? <CircularProgress size={22} /> : 'Update password'}
                </Button>
              </form>
            )}
          </CardContent>
        </Card>
      </Box>
    </Container>
  );
};

export default ResetPasswordPage;
