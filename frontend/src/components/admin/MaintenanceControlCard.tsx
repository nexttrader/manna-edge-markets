import React, { useState, useEffect } from 'react';
import { useMaintenance } from '../../context/MaintenanceContext';

const RETURN_TIME_PRESETS = [
  'Asia Session Today',
  'London Session Today',
  'NY Session Today',
  '21:00 EST',
];

export const MaintenanceControlCard: React.FC = () => {
  const { maintenance, toggleMaintenance } = useMaintenance();

  const [enabled, setEnabled] = useState(maintenance.enabled);
  const [returnTime, setReturnTime] = useState(maintenance.estimatedReturnTime || 'Asia Session Today');
  const [message, setMessage] = useState(maintenance.message || 'Manna is currently undergoing scheduled system maintenance.');
  const [isSaving, setIsSaving] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  useEffect(() => {
    setEnabled(maintenance.enabled);
    if (maintenance.estimatedReturnTime) setReturnTime(maintenance.estimatedReturnTime);
    if (maintenance.message) setMessage(maintenance.message);
  }, [maintenance]);

  const handleSave = async () => {
    setIsSaving(true);
    setStatusNotice(null);
    const success = await toggleMaintenance(enabled, message, returnTime);
    setIsSaving(false);
    if (success) {
      setStatusNotice(
        enabled
          ? 'Maintenance mode enabled. Clients now see the maintenance screen.'
          : 'Maintenance mode disabled. Clients can view live signals.'
      );
      setTimeout(() => setStatusNotice(null), 4000);
    } else {
      setStatusNotice('Failed to update maintenance settings.');
      setTimeout(() => setStatusNotice(null), 4000);
    }
  };

  const setPresetTime = (preset: string) => {
    setReturnTime(preset);
  };

  const isErrorNotice = statusNotice ? statusNotice.toLowerCase().includes('failed') : false;

  return (
    <div
      className="console-surface"
      style={{
        borderColor: enabled ? 'var(--op-red-border)' : undefined,
      }}
    >
      <div className="console-surface-header">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <h3 className="console-surface-title">Platform Maintenance Mode</h3>
            <span className={`console-badge ${enabled ? 'is-danger' : ''}`}>
              <span className="console-badge-dot" aria-hidden="true" />
              <span>{enabled ? 'Active' : 'Off'}</span>
            </span>
          </div>
          <p className="console-surface-desc">
            Restrict client access during scheduled maintenance windows while administrators retain full console access.
          </p>
        </div>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '10px' }}>
          <span
            style={{
              fontSize: '0.8rem',
              fontWeight: 600,
              color: enabled ? '#fca5a5' : 'var(--console-text-secondary)',
            }}
          >
            {enabled ? 'Lock Active' : 'Clients Live'}
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-label="Toggle platform maintenance mode"
            className="console-switch is-danger"
            onClick={() => setEnabled(!enabled)}
          />
        </div>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
          gap: '16px',
          marginBottom: '16px',
        }}
      >
        <div className="console-field">
          <label className="console-label" htmlFor="maintenance-return-time">
            Estimated Return Time
          </label>
          <input
            id="maintenance-return-time"
            type="text"
            className="console-input"
            value={returnTime}
            onChange={(e) => setReturnTime(e.target.value)}
            placeholder="e.g. Asia Session Today, 21:00 EST"
          />
          <div style={{ display: 'flex', gap: '6px', marginTop: '4px', flexWrap: 'wrap' }}>
            {RETURN_TIME_PRESETS.map((preset) => {
              const isSelected = returnTime === preset;
              return (
                <button
                  key={preset}
                  type="button"
                  className="console-btn console-btn-sm"
                  onClick={() => setPresetTime(preset)}
                  style={
                    isSelected
                      ? {
                          background: 'var(--admin-gold-soft)',
                          borderColor: 'var(--admin-gold-border)',
                          color: '#f4dc85',
                        }
                      : undefined
                  }
                >
                  {preset}
                </button>
              );
            })}
          </div>
        </div>

        <div className="console-field">
          <label className="console-label" htmlFor="maintenance-client-message">
            Client Announcement Message
          </label>
          <input
            id="maintenance-client-message"
            type="text"
            className="console-input"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Manna is undergoing scheduled maintenance..."
          />
        </div>
      </div>

      {statusNotice && (
        <div
          role="status"
          style={{
            padding: '10px 14px',
            borderRadius: '8px',
            background: isErrorNotice ? 'var(--op-red-bg)' : 'var(--op-green-bg)',
            border: `1px solid ${isErrorNotice ? 'var(--op-red-border)' : 'var(--op-green-border)'}`,
            color: isErrorNotice ? '#fca5a5' : 'var(--op-green-bright)',
            fontSize: '0.82rem',
            fontWeight: 600,
            marginBottom: '14px',
          }}
        >
          {statusNotice}
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
        <button
          type="button"
          className={`console-btn ${enabled ? 'console-btn-danger' : 'console-btn-primary'}`}
          onClick={handleSave}
          disabled={isSaving}
        >
          {isSaving ? 'Saving...' : enabled ? 'Save & Enable Maintenance' : 'Save Settings'}
        </button>
      </div>
    </div>
  );
};
