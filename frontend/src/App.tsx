import { useEffect } from 'react';
import { BrowserRouter, Routes, Route, Outlet } from 'react-router-dom';
import { AuthProvider, useAuth } from './hooks/useAuth';
import { ProtectedRoute } from './components/ProtectedRoute';
import { Login } from './pages/Login';
import { OAuthAuthorize } from './pages/OAuthAuthorize';
import { PrivacyPolicy } from './pages/PrivacyPolicy';
import { TermsOfUse } from './pages/TermsOfUse';
import { ConsentGate } from './components/privacy/ConsentGate';
import { SearchPage } from './pages/Search';
import { Library } from './pages/Library';
import { Profile } from './pages/Profile';
import { TransmediaPage } from './pages/Transmedia';
import { Social } from './pages/Social';
import { Navbar } from './components/ui/Navbar';

function Layout({ children }: { children?: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-[var(--color-floresta-negra)] text-[var(--color-seda-milharal)] p-4 md:p-8 flex flex-col md:flex-row">
      <Navbar />

      {/* Main Content */}
      <main className="flex-1 min-w-0">
        {children ?? <Outlet />}
      </main>
    </div>
  );
}

function OAuthRedirectGuard({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();

  useEffect(() => {
    if (user) {
      const pendingRaw = sessionStorage.getItem('pending_oauth');
      if (pendingRaw) {
        try {
          const pending = JSON.parse(pendingRaw);
          if (pending.clientId && pending.redirectUri) {
            sessionStorage.removeItem('pending_oauth');
            const target = `/oauth/authorize?client_id=${encodeURIComponent(pending.clientId)}&redirect_uri=${encodeURIComponent(pending.redirectUri)}&state=${encodeURIComponent(pending.state || '')}`;
            window.location.href = target;
          }
        } catch {}
      }
    }
  }, [user]);

  return <>{children}</>;
}

/**
 * Shell protegido persistente: evita remontagem da Navbar e do ConsentGate
 * durante transições de rota, evitando disparos repetidos de notificações e consentimento.
 */
function ProtectedLayout({ children }: { children?: React.ReactNode }) {
  return (
    <ProtectedRoute>
      <ConsentGate>
        <Layout>{children}</Layout>
      </ConsentGate>
    </ProtectedRoute>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <OAuthRedirectGuard>
        <BrowserRouter>
          <Routes>
            {/* Rotas Públicas de Autenticação, Autorização e Conformidade Legal */}
            <Route path="/login" element={<Login />} />
            <Route path="/oauth/authorize" element={<OAuthAuthorize />} />
            <Route path="/privacidade" element={<PrivacyPolicy />} />
            <Route path="/termos" element={<TermsOfUse />} />

            {/* Rotas Privadas/Protegidas com Shell Persistente */}
            <Route element={<ProtectedLayout />}>
              <Route path="/" element={<Library />} />
              <Route path="/library" element={<Library />} />
              <Route path="/profile" element={<Profile />} />
              <Route path="/search" element={<SearchPage />} />
              <Route path="/transmedia" element={<TransmediaPage />} />
              <Route path="/social" element={<Social />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </OAuthRedirectGuard>
    </AuthProvider>
  );
}
