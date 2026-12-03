import { createContext, useContext, useState, useEffect, useCallback } from 'react';
import api from '../utils/api';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const token = api.getToken();
    if (token) {
      api.get('/auth/me')
        .then((u) => setUser(u))
        .catch(() => api.setToken(null))
        .finally(() => setLoading(false));
    } else {
      setLoading(false);
    }
  }, []);

  const login = useCallback(async (emailOrPhone, password) => {
    const data = await api.login(emailOrPhone, password);
    // OTP varsa data.user yok, sadece requiresOtp + tempToken gelir.
    if (data.user) setUser(data.user);
    return data;
  }, []);

  // OTP doğrulama sonrası user'ı context'e koy
  const setUserAfterOtp = useCallback((u) => setUser(u), []);

  const logout = useCallback(() => {
    setUser(null);
    api.logout();
  }, []);

  return (
    <AuthContext.Provider value={{ user, login, logout, loading, setUserAfterOtp, isAdmin: user?.role === 'ADMIN' }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
