import React from 'react';
import { useAuth } from '../context/AuthContext';
import { useMaintenance } from '../context/MaintenanceContext';
import { ConsoleIcon } from './admin/ui/ConsoleIcons';

export const AdminMaintenanceBanner: React.FC = () => {
  const { effectiveRole } = useAuth();
  const { maintenance, toggleMaintenance } = useMaintenance();

  const isAdmin = effectiveRole === 'admin' || effectiveRole === 'super_admin';

  if (!isAdmin || !maintenance.enabled) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        background: '#5c161e',
        borderBottom: '1px solid rgba(252,165,165,0.28)',
        color: '#fef2f2',
        padding: '8px 16px',
        fontFamily: "var(--font-body, 'Barlow', system-ui, sans-serif)",
        fontSize: '0.82rem',
        lineHeight: 1.4,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexWrap: 'wrap',
        gap: '12px',
        position: 'sticky',
        top: 0,
        zIndex: 110,
      }}
    >
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '8px',
          color: '#fee2e2',
        }}
      >
        <ConsoleIcon name="wrench" size={14} />
        <span>
          <strong style={{ color: '#ffffff', fontWeight: 700 }}>Maintenance Mode Active</strong>
          {' — Clients currently see the maintenance screen.'}
          {maintenance.estimatedReturnTime && (
            <>
              {' Estimated return: '}
              <strong style={{ color: '#ffffff', fontWeight: 600 }}>
                {maintenance.estimatedReturnTime}
              </strong>
            </>
          )}
        </span>
      </span>

      <button
        type="button"
        onClick={() => toggleMaintenance(false)}
        style={{
          background: 'rgba(255, 255, 255, 0.12)',
          color: '#ffffff',
          border: '1px solid rgba(252, 165, 165, 0.38)',
          padding: '4px 10px',
          borderRadius: '6px',
          cursor: 'pointer',
          fontFamily: "var(--font-body, 'Barlow', system-ui, sans-serif)",
          fontWeight: 600,
          fontSize: '0.76rem',
          transition: 'background-color 0.15s ease, border-color 0.15s ease',
        }}
      >
        Disable Maintenance
      </button>
    </div>
  );
};
