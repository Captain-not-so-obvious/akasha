import React, { createContext, useContext, useEffect, useState } from 'react';
import type { User, Session } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { clearClientCache } from '../lib/clientCache';

interface AuthContextType {
  user: User | null;
  session: Session | null;
  loading: boolean;
  signInWithGoogle: (returnTo?: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const BACKEND_URL = import.meta.env.VITE_BACKEND_URL ?? 'http://localhost:3000';

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;

    // 1. Tentar recuperar o usuário pelo cookie via backend ou pela sessão Supabase existente
    const restoreSession = async () => {
      try {
        const { data: { session: localSession } } = await supabase.auth.getSession();

        const headers: Record<string, string> = {};
        if (localSession?.access_token) {
          headers['Authorization'] = `Bearer ${localSession.access_token}`;
        }

        const res = await fetch(`${BACKEND_URL}/auth/me`, {
          credentials: 'include',
          headers,
        });

        if (res.ok) {
          const data = await res.json();
          if (mounted && data.user) {
            const nextUser = data.user as User;
            setUser((prev) =>
              prev?.id === nextUser.id && prev?.email === nextUser.email ? prev : nextUser
            );
            if (localSession) setSession(localSession);
          }
        } else if (localSession?.user) {
          // Fallback caso cookies terceiros estejam bloqueados no navegador
          if (mounted) {
            const nextUser = localSession.user;
            setUser((prev) =>
              prev?.id === nextUser.id && prev?.email === nextUser.email ? prev : nextUser
            );
            setSession(localSession);
          }
        }
      } catch (err) {
        console.error('Erro ao restaurar sessão pelo backend:', err);
      } finally {
        if (mounted) setLoading(false);
      }
    };

    restoreSession();

    // 2. Escutar mudanças (Ex: Redirect do OAuth que traz o token na URL)
    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (!mounted) return;
      
      setSession(session);
      
      if (session && (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED')) {
        const nextUser = session.user;
        setUser((prev) =>
          prev?.id === nextUser.id && prev?.email === nextUser.email ? prev : nextUser
        );
        // Envia os tokens para o backend gravar nos cookies HttpOnly
        try {
          await fetch(`${BACKEND_URL}/auth/session`, {
            method: 'POST',
            headers: { 
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${session.access_token}`
            },
            credentials: 'include',
            body: JSON.stringify({
              access_token: session.access_token,
              refresh_token: session.refresh_token,
            }),
          });
        } catch (err) {
          console.error('Falha ao gravar cookies seguros no backend:', err);
        }
      } else if (event === 'SIGNED_OUT') {
        setUser(null);
      }
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);

  const signInWithGoogle = async (returnTo?: string) => {
    try {
      setLoading(true);
      
      let redirectUrl = window.location.origin;
      if (returnTo) {
        redirectUrl = `${window.location.origin}/login?returnTo=${encodeURIComponent(returnTo)}`;
      }

      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: redirectUrl,
        },
      });
      if (error) throw error;
    } catch (error) {
      setLoading(false);
      console.error('Erro no login via Google OAuth:', error);
      throw error;
    }
  };

  const signOut = async () => {
    try {
      setLoading(true);
      // Limpa os cookies no backend
      await fetch(`${BACKEND_URL}/auth/session`, {
        method: 'DELETE',
        credentials: 'include',
      });
      
      const { error } = await supabase.auth.signOut();
      if (error) throw error;

      clearClientCache();
      setUser(null);
    } catch (error) {
      console.error('Erro ao efetuar logout:', error);
      throw error;
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthContext.Provider value={{ user, session, loading, signInWithGoogle, signOut }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth deve ser usado dentro de um AuthProvider');
  }
  return context;
};
