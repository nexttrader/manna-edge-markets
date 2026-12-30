import { useEffect, useState } from 'react';
import { Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { HomePage } from './pages/HomePage';
import { Dashboard } from './pages/Dashboard';
import { LoginPage } from './pages/LoginPage';
import { AdminPanel } from './pages/AdminPanel';
import { SuperAdminPanel } from './pages/SuperAdminPanel';
import { SetupDetail } from './pages/SetupDetail';
import { EdgeFinderPage } from './pages/EdgeFinderPage';
import { TradingViewSetupPage } from './pages/TradingViewSetupPage';
import { RecordWallPage } from './pages/RecordWallPage';
import { useAuth } from './context/AuthContext';
import { useEdgeFinderAccess } from './hooks/useEdgeFinder';
import { useEdgeFinderBridgeAccess } from './hooks/useEdgeFinderBridge';
import { MaintenanceProvider } from './context/MaintenanceContext';
import { AdminMaintenanceBanner } from './components/AdminMaintenanceBanner';
import { ImpersonationBanner } from './components/ImpersonationBanner';
import { MasterPasscodeModal } from './components/MasterPasscodeModal';
import { FirstLoginPasswordModal } from './components/FirstLoginPasswordModal';
import { TrialExpiredModal } from './components/TrialExpiredModal';
import { NewFeaturesModal } from './components/NewFeaturesModal';
import { telemetryTracker } from './services/telemetryTracker';

function ProtectedTraderRoute({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
}

function ProtectedAdminRoute({ children }: { children: React.ReactNode }) {
  const { user, effectiveRole } = useAuth();
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  if (effectiveRole !== 'admin' && effectiveRole !== 'super_admin') {
    return <Navigate to="/dashboard" replace />;
  }
  return <>{children}</>;
}

function ProtectedEdgeFinderRoute({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const { canAccessEdgeFinder, loading } = useEdgeFinderAccess();

  if (loading && !canAccessEdgeFinder) {
    return (
      <div style={{
        minHeight: '100vh',
        background: '#140926',
        color: '#DFC46B',
        display: 'grid',
        placeItems: 'center',
        fontFamily: 'monospace'
      }}>
        Verifying Manna EdgeFinder Pro clearance...
      </div>
    );
  }

  if (!canAccessEdgeFinder) {
    return <Navigate to={user ? '/dashboard' : '/'} replace />;
  }

  return <>{children}</>;
}

function ProtectedBridgeRoute({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const { canAccessBridge, loading } = useEdgeFinderBridgeAccess();

  if (loading && !canAccessBridge) {
    return (
      <div style={{
        minHeight: '100vh',
        background: '#140926',
        color: '#DFC46B',
        display: 'grid',
        placeItems: 'center',
        fontFamily: 'monospace'
      }}>
        Verifying TradingView Auto-Plot access...
      </div>
    );
  }

  if (!canAccessBridge) {
    return <Navigate to={user ? '/dashboard' : '/'} replace />;
  }

  return <>{children}</>;
}

function ProtectedSuperAdminRoute({ children }: { children: React.ReactNode }) {
  const { user, isRealSuperAdmin, effectiveRole } = useAuth();
  const navigate = useNavigate();

  if (effectiveRole === 'super_admin') {
    return <>{children}</>;
  }

  if (isRealSuperAdmin) {
    return <Navigate to={effectiveRole === 'admin' ? '/admin' : '/dashboard'} replace />;
  }

  if (!user) {
    return (
      <MasterPasscodeModal
        onSuccess={() => {}}
        onCancel={() => navigate('/dashboard')}
      />
    );
  }

  return (
    <MasterPasscodeModal
      onSuccess={() => {}}
      onCancel={() => navigate('/dashboard')}
    />
  );
}

function App() {
  const location = useLocation();
  const navigate = useNavigate();
  const { elevateToSuperAdmin } = useAuth();
  const [showSecretModal, setShowSecretModal] = useState(false);

  useEffect(() => {
    telemetryTracker.trackPageView(location.pathname);
  }, [location.pathname]);

  // Global Secret Type-In Sequence: Typing "5287" anywhere on any page
  useEffect(() => {
    let typedBuffer = '';
    let resetTimer: any;

    const handleKeyDown = (e: KeyboardEvent) => {
      // Ignore typing inside input/textarea fields
      if (['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement)?.tagName)) {
        return;
      }

      // Check Ctrl+Shift+K hotkey
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowSecretModal(true);
        return;
      }

      // Buffer typed digits/letters
      if (/^[0-9a-zA-Z]$/.test(e.key)) {
        typedBuffer += e.key;
        clearTimeout(resetTimer);
        resetTimer = setTimeout(() => { typedBuffer = ''; }, 3000);

        if (typedBuffer.endsWith('5287') || typedBuffer.toLowerCase().endsWith('manna')) {
          elevateToSuperAdmin();
          typedBuffer = '';
          navigate('/vault-5287');
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      clearTimeout(resetTimer);
    };
  }, [elevateToSuperAdmin, navigate]);

  return (
    <MaintenanceProvider>
      <AdminMaintenanceBanner />
      <ImpersonationBanner />
      <FirstLoginPasswordModal />
      <TrialExpiredModal />
      <NewFeaturesModal />
      {showSecretModal && (
        <MasterPasscodeModal
          onSuccess={() => setShowSecretModal(false)}
          onCancel={() => setShowSecretModal(false)}
        />
      )}
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/client" element={<Navigate to="/dashboard" replace />} />
        <Route 
          path="/dashboard" 
          element={
            <ProtectedTraderRoute>
              <Dashboard />
            </ProtectedTraderRoute>
          } 
        />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/activate" element={<LoginPage />} />
        <Route path="/reset-password" element={<LoginPage initialMode="reset" />} />
        <Route path="/signup" element={<LoginPage initialMode="demo" />} />
        <Route path="/trial" element={<LoginPage initialMode="demo" />} />
        <Route 
          path="/admin" 
          element={
            <ProtectedAdminRoute>
              <AdminPanel />
            </ProtectedAdminRoute>
          } 
        />
        {/* Secret Master Telemetry Desk */}
        <Route 
          path="/vault-5287" 
          element={
            <ProtectedSuperAdminRoute>
              <SuperAdminPanel />
            </ProtectedSuperAdminRoute>
          } 
        />
        <Route path="/super-admin" element={<Navigate to="/dashboard" replace />} />
        <Route path="/vault-7729" element={<Navigate to="/dashboard" replace />} />
        <Route path="/record-wall" element={<RecordWallPage />} />
        <Route 
          path="/edge-finder" 
          element={
            <ProtectedEdgeFinderRoute>
              <EdgeFinderPage />
            </ProtectedEdgeFinderRoute>
          } 
        />
        <Route
          path="/tradingview-setup"
          element={
            <ProtectedBridgeRoute>
              <TradingViewSetupPage />
            </ProtectedBridgeRoute>
          }
        />
        <Route 
          path="/setup/:id" 
          element={
            <ProtectedTraderRoute>
              <SetupDetail />
            </ProtectedTraderRoute>
          } 
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </MaintenanceProvider>
  );
}

export default App;
