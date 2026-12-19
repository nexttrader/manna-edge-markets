import React, { useState, useEffect, useCallback } from 'react';
import { useAuth } from '../context/AuthContext';
import { API_BASE } from '../config';
import { ConsoleIcon } from './admin/ui/ConsoleIcons';
import './AdminSupportInbox.css';

type AdminSubTab = 'centralised' | 'mine' | 'transfers';

interface Ticket {
  id: string;
  createdAt: string;
  updatedAt: string;
  userId: string;
  userName: string;
  userEmail: string;
  requestedTier?: string;
  currentTier?: string;
  type: string;
  subject: string;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  status: 'unassigned' | 'claimed' | 'pending_transfer' | 'awaiting_payment' | 'resolved' | 'closed';
  claimedBy: string | null;
  claimedByName: string | null;
  claimedAt: string | null;
  transferToEmail: string | null;
  transferToName: string | null;
  transferNote: string | null;
  transferRequestedAt: string | null;
  invoiceSent: boolean;
  invoiceSentAt: string | null;
  invoiceDetails?: any;
  resolvedBy: string | null;
  resolvedByName: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  messages: TicketMessage[];
  timeline: TicketEvent[];
  unreadByAdmin: number;
}

interface TicketMessage {
  id: string;
  at: string;
  fromName: string;
  fromEmail: string;
  fromRole: string;
  body: string;
  type: string;
  invoiceDetails?: any;
  readByUser: boolean;
  readByAdmin: boolean;
}

interface TicketEvent {
  at: string;
  actorName: string;
  event: string;
  note?: string;
}

const PRIORITY_BADGE_CLASS: Record<string, string> = {
  urgent: 'is-danger',
  high: 'is-warning',
  normal: 'is-info',
  low: '',
};

const STATUS_META: Record<string, { label: string; badgeClass: string }> = {
  unassigned: { label: 'Unassigned', badgeClass: 'is-danger' },
  claimed: { label: 'Claimed', badgeClass: 'is-gold' },
  pending_transfer: { label: 'Pending Transfer', badgeClass: 'is-info' },
  awaiting_payment: { label: 'Awaiting Payment', badgeClass: 'is-vault' },
  resolved: { label: 'Resolved', badgeClass: 'is-success' },
  closed: { label: 'Closed', badgeClass: '' },
};

const TIER_LABEL: Record<string, string> = {
  futures_forex: 'Futures & Forex VIP',
  forex_only: 'Forex Only Pro',
  free: 'Free Tier',
};

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function isStale(iso: string): boolean {
  return Date.now() - new Date(iso).getTime() > 24 * 60 * 60 * 1000;
}

export const AdminSupportInbox: React.FC = () => {
  const { user } = useAuth();
  const [subTab, setSubTab] = useState<AdminSubTab>('centralised');
  const [allTickets, setAllTickets] = useState<Ticket[]>([]);
  const [myTickets, setMyTickets] = useState<Ticket[]>([]);
  const [transferTickets, setTransferTickets] = useState<Ticket[]>([]);
  const [selectedTicket, setSelectedTicket] = useState<Ticket | null>(null);
  const [loading, setLoading] = useState(false);

  // Reply state
  const [replyBody, setReplyBody] = useState('');
  const [replyLoading, setReplyLoading] = useState(false);

  // Transfer state
  const [showTransferForm, setShowTransferForm] = useState(false);
  const [allAdmins, setAllAdmins] = useState<any[]>([]);
  const [transferTo, setTransferTo] = useState('');
  const [transferToName, setTransferToName] = useState('');
  const [transferNote, setTransferNote] = useState('');
  const [transferLoading, setTransferLoading] = useState(false);

  // Invoice state
  const [showInvoiceForm, setShowInvoiceForm] = useState(false);
  const [invoiceTier, setInvoiceTier] = useState<'forex_only' | 'futures_forex'>('futures_forex');
  const [invoiceAmount, setInvoiceAmount] = useState('297');
  const [invoiceInstructions, setInvoiceInstructions] = useState('Please transfer payment to our designated account. Reference your email address as the payment description.');
  const [invoiceBankDetails, setInvoiceBankDetails] = useState('');
  const [invoiceDueDate, setInvoiceDueDate] = useState('');
  const [invoiceLoading, setInvoiceLoading] = useState(false);

  // Resolve state
  const [showResolveForm, setShowResolveForm] = useState(false);
  const [resolveNote, setResolveNote] = useState('');
  const [upgradeTier, setUpgradeTier] = useState(true);
  const [resolveLoading, setResolveLoading] = useState(false);

  const adminEmail = user?.email || '';
  const adminName = user?.name || '';

  const fetchAll = useCallback(async () => {
    if (!adminEmail) return;
    setLoading(true);
    try {
      const [allRes, mineRes, transRes, adminsRes] = await Promise.all([
        fetch(`${API_BASE}/api/support/tickets`),
        fetch(`${API_BASE}/api/support/tickets/admin/${encodeURIComponent(adminEmail)}`),
        fetch(`${API_BASE}/api/support/tickets/pending-transfer/${encodeURIComponent(adminEmail)}`),
        fetch(`${API_BASE}/api/support/admins`)
      ]);
      const [allData, mineData, transData, adminsData] = await Promise.all([
        allRes.json(), mineRes.json(), transRes.json(), adminsRes.json()
      ]);
      if (allData.tickets) setAllTickets(allData.tickets);
      if (mineData.tickets) setMyTickets(mineData.tickets);
      if (transData.tickets) setTransferTickets(transData.tickets);
      if (adminsData.admins) setAllAdmins(adminsData.admins.filter((a: any) => a.email !== adminEmail));
    } finally {
      setLoading(false);
    }
  }, [adminEmail]);

  useEffect(() => { fetchAll(); }, [fetchAll]);

  // Polling every 15 seconds
  useEffect(() => {
    const interval = setInterval(fetchAll, 15000);
    return () => clearInterval(interval);
  }, [fetchAll]);

  const openTicket = (t: Ticket) => {
    setSelectedTicket(t);
    setReplyBody('');
    setShowTransferForm(false);
    setShowInvoiceForm(false);
    setShowResolveForm(false);
    // Mark as read
    fetch(`${API_BASE}/api/support/tickets/${t.id}/read-by-admin`, { method: 'POST' });
  };

  const handleClaim = async (ticketId: string) => {
    const res = await fetch(`${API_BASE}/api/support/tickets/${ticketId}/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ adminEmail, adminName })
    });
    const data = await res.json();
    if (!res.ok) return alert(data.error);
    if (data.ticket) setSelectedTicket(data.ticket);
    fetchAll();
  };

  const handleReply = async () => {
    if (!replyBody.trim() || !selectedTicket) return;
    setReplyLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/support/tickets/${selectedTicket.id}/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adminEmail, adminName, body: replyBody })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setSelectedTicket(data.ticket);
      setReplyBody('');
      fetchAll();
    } catch (e: any) {
      alert(e.message);
    } finally {
      setReplyLoading(false);
    }
  };

  const handleTransfer = async () => {
    if (!transferTo || !selectedTicket) return;
    setTransferLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/support/tickets/${selectedTicket.id}/transfer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adminEmail, adminName, toAdminEmail: transferTo, toAdminName: transferToName, note: transferNote })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setSelectedTicket(data.ticket);
      setShowTransferForm(false);
      setTransferTo('');
      setTransferNote('');
      fetchAll();
    } catch (e: any) {
      alert(e.message);
    } finally {
      setTransferLoading(false);
    }
  };

  const handleAcceptTransfer = async (ticketId: string) => {
    const res = await fetch(`${API_BASE}/api/support/tickets/${ticketId}/accept-transfer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ adminEmail, adminName })
    });
    const data = await res.json();
    if (!res.ok) return alert(data.error);
    if (data.ticket) setSelectedTicket(data.ticket);
    fetchAll();
  };

  const handleDeclineTransfer = async (ticketId: string) => {
    const reason = window.prompt('Reason for declining (optional):') ?? '';
    const res = await fetch(`${API_BASE}/api/support/tickets/${ticketId}/decline-transfer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ adminEmail, adminName, reason })
    });
    const data = await res.json();
    if (!res.ok) return alert(data.error);
    fetchAll();
  };

  const handleSendInvoice = async () => {
    if (!selectedTicket) return;
    setInvoiceLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/support/tickets/${selectedTicket.id}/send-invoice`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          adminEmail, adminName,
          invoice: {
            tier: invoiceTier,
            amount: invoiceAmount,
            currency: 'USD',
            paymentInstructions: invoiceInstructions,
            bankDetails: invoiceBankDetails,
            dueDate: invoiceDueDate || new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toLocaleDateString()
          }
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setSelectedTicket(data.ticket);
      setShowInvoiceForm(false);
      fetchAll();
    } catch (e: any) {
      alert(e.message);
    } finally {
      setInvoiceLoading(false);
    }
  };

  const handleResolve = async () => {
    if (!selectedTicket) return;
    setResolveLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/support/tickets/${selectedTicket.id}/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adminEmail, adminName, note: resolveNote, upgradeTier })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setSelectedTicket(data.ticket);
      setShowResolveForm(false);
      fetchAll();
    } catch (e: any) {
      alert(e.message);
    } finally {
      setResolveLoading(false);
    }
  };

  const handleReopen = async (ticketId: string) => {
    const res = await fetch(`${API_BASE}/api/support/tickets/${ticketId}/reopen`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ adminEmail, adminName })
    });
    const data = await res.json();
    if (!res.ok) return alert(data.error);
    if (data.ticket) setSelectedTicket(data.ticket);
    fetchAll();
  };

  // Counts for tab badges
  const unassignedCount = allTickets.filter(t => t.status === 'unassigned').length;
  const myCount = myTickets.length;
  const transferCount = transferTickets.length;

  const displayList = subTab === 'centralised' ? allTickets :
                      subTab === 'mine' ? myTickets : transferTickets;

  const selectedStatus = selectedTicket ? (STATUS_META[selectedTicket.status] || STATUS_META.unassigned) : null;

  return (
    <div className="asi-root">
      {/* Sub-tabs */}
      <div className="asi-tabs">
        <div className="console-segmented" role="tablist" aria-label="Support queues">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'centralised'}
            className={`console-segmented-btn ${subTab === 'centralised' ? 'is-active is-gold' : ''}`}
            onClick={() => setSubTab('centralised')}
          >
            <span>Central Inbox</span>
            {unassignedCount > 0 && (
              <span className="console-badge is-danger console-tabular">{unassignedCount}</span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'mine'}
            className={`console-segmented-btn ${subTab === 'mine' ? 'is-active is-gold' : ''}`}
            onClick={() => setSubTab('mine')}
          >
            <span>My Assigned</span>
            {myCount > 0 && (
              <span className="console-badge is-gold console-tabular">{myCount}</span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'transfers'}
            className={`console-segmented-btn ${subTab === 'transfers' ? 'is-active is-gold' : ''}`}
            onClick={() => setSubTab('transfers')}
          >
            <span>Pending Transfers</span>
            {transferCount > 0 && (
              <span className="console-badge is-info console-tabular">{transferCount}</span>
            )}
          </button>
        </div>

        <button
          type="button"
          className="console-btn console-btn-sm"
          onClick={fetchAll}
          disabled={loading}
          title="Refresh tickets"
        >
          <ConsoleIcon name="refresh" size={13} />
          <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
        </button>
      </div>

      <div className="asi-body">
        {/* Left panel: ticket list */}
        <div className="asi-list">
          {displayList.length === 0 && (
            <div className="asi-empty">
              {loading
                ? 'Loading support queue...'
                : subTab === 'transfers'
                ? 'No pending transfers assigned to you.'
                : 'No tickets in this queue.'}
            </div>
          )}
          {displayList.map(ticket => {
            const st = STATUS_META[ticket.status] || STATUS_META.unassigned;
            const stale = ticket.status === 'unassigned' && isStale(ticket.createdAt);
            const isSelected = selectedTicket?.id === ticket.id;
            const isMine = ticket.claimedBy === adminEmail;
            const priorityClass = PRIORITY_BADGE_CLASS[ticket.priority] || '';

            return (
              <div
                key={ticket.id}
                role="button"
                tabIndex={0}
                className={`asi-ticket-card ${isSelected ? 'selected' : ''}`}
                onClick={() => openTicket(ticket)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openTicket(ticket);
                  }
                }}
              >
                <div className="asi-card-header">
                  <span className="asi-card-subject">{ticket.subject}</span>
                  <span className="asi-card-time console-tabular">{timeAgo(ticket.createdAt)}</span>
                </div>
                <div className="asi-card-meta">
                  <span className="asi-card-user">{ticket.userName}</span>
                  {ticket.requestedTier && (
                    <span className={`asi-card-tier ${ticket.requestedTier === 'futures_forex' ? '' : 'is-vault'}`}>
                      {TIER_LABEL[ticket.requestedTier] || ticket.requestedTier}
                    </span>
                  )}
                </div>
                <div className="asi-card-footer">
                  <span className={`console-badge ${st.badgeClass}`}>
                    <span className="console-badge-dot" aria-hidden="true" />
                    <span>
                      {st.label}
                      {isMine && ticket.status === 'claimed' && ' (you)'}
                      {ticket.status === 'claimed' && !isMine && ticket.claimedByName && ` · ${ticket.claimedByName}`}
                      {ticket.status === 'pending_transfer' && ticket.claimedBy === adminEmail && ` · awaiting ${ticket.transferToName}`}
                    </span>
                  </span>
                  <span className={`console-badge ${priorityClass}`}>
                    {ticket.priority.charAt(0).toUpperCase() + ticket.priority.slice(1)}
                  </span>
                  {stale && <span className="console-badge is-danger">Stale &gt;24h</span>}
                  {ticket.unreadByAdmin > 0 && <span className="asi-unread-dot" aria-label="Unread messages" />}
                </div>
              </div>
            );
          })}
        </div>

        {/* Right panel: ticket detail */}
        <div className="asi-detail">
          {!selectedTicket ? (
            <div className="asi-detail-empty">
              <span className="asi-detail-empty-icon">
                <ConsoleIcon name="support" size={20} />
              </span>
              <p style={{ margin: 0 }}>Select a ticket from the queue to inspect the thread and take action.</p>
            </div>
          ) : (
            <div className="asi-detail-content">
              {/* Header */}
              <div className="asi-detail-header">
                <div className="asi-detail-subject">{selectedTicket.subject}</div>
                <div className="asi-detail-meta-row">
                  <span>
                    <strong style={{ color: 'var(--console-text-primary)' }}>{selectedTicket.userName}</strong>
                    {' · '}
                    {selectedTicket.userEmail}
                  </span>
                  {selectedTicket.requestedTier && (
                    <span className="console-badge is-gold">
                      Requesting: {TIER_LABEL[selectedTicket.requestedTier] || selectedTicket.requestedTier}
                    </span>
                  )}
                </div>
                <div className="asi-detail-meta-row">
                  {selectedStatus && (
                    <span className={`console-badge ${selectedStatus.badgeClass}`}>
                      <span className="console-badge-dot" aria-hidden="true" />
                      <span>{selectedStatus.label}</span>
                    </span>
                  )}
                  <span className={`console-badge ${PRIORITY_BADGE_CLASS[selectedTicket.priority] || ''}`}>
                    {selectedTicket.priority.charAt(0).toUpperCase() + selectedTicket.priority.slice(1)} Priority
                  </span>
                  <span className="asi-detail-created console-tabular">
                    Created {timeAgo(selectedTicket.createdAt)}
                  </span>
                </div>
              </div>

              {/* Transfer pending notice for pending_transfer owned by me */}
              {selectedTicket.status === 'pending_transfer' && selectedTicket.claimedBy === adminEmail && (
                <div className="asi-notice asi-notice-info">
                  Awaiting <strong>{selectedTicket.transferToName}</strong> to accept this transfer.
                  {selectedTicket.transferNote && (
                    <div className="asi-notice-note">Note: {selectedTicket.transferNote}</div>
                  )}
                </div>
              )}

              {/* Transfer action for target admin */}
              {selectedTicket.status === 'pending_transfer' && selectedTicket.transferToEmail === adminEmail && (
                <div className="asi-notice asi-notice-gold">
                  <strong>{selectedTicket.claimedByName}</strong> is transferring this ticket to you.
                  {selectedTicket.transferNote && (
                    <div className="asi-notice-note">Note: &ldquo;{selectedTicket.transferNote}&rdquo;</div>
                  )}
                  <div className="asi-transfer-actions">
                    <button
                      type="button"
                      className="console-btn console-btn-success console-btn-sm"
                      onClick={() => handleAcceptTransfer(selectedTicket.id)}
                    >
                      Accept Transfer
                    </button>
                    <button
                      type="button"
                      className="console-btn console-btn-danger console-btn-sm"
                      onClick={() => handleDeclineTransfer(selectedTicket.id)}
                    >
                      Decline
                    </button>
                  </div>
                </div>
              )}

              {/* Claim button if unassigned */}
              {selectedTicket.status === 'unassigned' && (
                <div className="asi-action-row">
                  <button
                    type="button"
                    className="console-btn console-btn-primary"
                    onClick={() => handleClaim(selectedTicket.id)}
                  >
                    Claim Ticket
                  </button>
                </div>
              )}

              {/* Invoice sent notice */}
              {selectedTicket.invoiceSent && selectedTicket.invoiceDetails && (
                <div className="asi-notice asi-notice-vault">
                  Invoice sent for <strong>{selectedTicket.invoiceDetails.tierLabel}</strong> —{' '}
                  <span className="console-tabular">${selectedTicket.invoiceDetails.amount}/mo</span>
                  <span className="console-tabular" style={{ color: 'var(--console-text-muted)', fontSize: '0.76rem', marginLeft: 8 }}>
                    ({timeAgo(selectedTicket.invoiceSentAt!)})
                  </span>
                </div>
              )}

              {/* Message thread */}
              <div className="asi-messages">
                {selectedTicket.messages.map(msg => (
                  <div
                    key={msg.id}
                    className={`asi-msg ${
                      msg.fromRole === 'trader'
                        ? 'from-user'
                        : msg.fromRole === 'system'
                        ? 'from-system'
                        : 'from-admin'
                    }`}
                  >
                    <div className="asi-msg-header">
                      <strong>{msg.fromName}</strong>
                      <span className="asi-msg-role">
                        {msg.fromRole === 'trader' ? 'Client' : msg.fromRole === 'system' ? 'System' : 'Admin'}
                      </span>
                      {msg.type === 'invoice' && <span className="console-badge is-vault">Invoice</span>}
                      <span className="asi-msg-time console-tabular">{timeAgo(msg.at)}</span>
                    </div>
                    <div className="asi-msg-body">
                      {msg.body.split('\n').map((line, i) => (
                        <span key={i}>{line}<br /></span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>

              {/* Timeline */}
              <details className="asi-timeline-wrap">
                <summary className="asi-timeline-toggle">
                  Activity Timeline (<span className="console-tabular">{selectedTicket.timeline.length}</span> events)
                </summary>
                <div className="asi-timeline">
                  {selectedTicket.timeline.map((ev, i) => (
                    <div key={i} className="asi-timeline-item">
                      <span className="asi-timeline-dot" aria-hidden="true" />
                      <div>
                        <span className="asi-timeline-actor">{ev.actorName}</span>
                        <span className="asi-timeline-event"> — {ev.event.replace(/_/g, ' ')}</span>
                        {ev.note && <div className="asi-timeline-note">&ldquo;{ev.note}&rdquo;</div>}
                        <div className="asi-timeline-time console-tabular">{timeAgo(ev.at)}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </details>

              {/* Action buttons — only for claimed + claimedBy me */}
              {(selectedTicket.status === 'claimed' || selectedTicket.status === 'awaiting_payment') && selectedTicket.claimedBy === adminEmail && (
                <div className="asi-actions">
                  <div className="asi-reply-box">
                    <textarea
                      placeholder="Write a reply to the client..."
                      value={replyBody}
                      onChange={e => setReplyBody(e.target.value)}
                      className="console-textarea"
                      rows={3}
                    />
                    <button
                      type="button"
                      className="console-btn console-btn-primary"
                      onClick={handleReply}
                      disabled={replyLoading || !replyBody.trim()}
                    >
                      {replyLoading ? 'Sending...' : 'Send Reply'}
                    </button>
                  </div>

                  <div className="asi-action-row">
                    {!selectedTicket.invoiceSent && (
                      <button
                        type="button"
                        className="console-btn console-btn-sm"
                        onClick={() => { setShowInvoiceForm(true); setShowTransferForm(false); setShowResolveForm(false); }}
                      >
                        Send Invoice
                      </button>
                    )}
                    <button
                      type="button"
                      className="console-btn console-btn-sm"
                      onClick={() => { setShowTransferForm(true); setShowInvoiceForm(false); setShowResolveForm(false); }}
                    >
                      Transfer Ticket
                    </button>
                    <button
                      type="button"
                      className="console-btn console-btn-success console-btn-sm"
                      onClick={() => { setShowResolveForm(true); setShowInvoiceForm(false); setShowTransferForm(false); }}
                    >
                      Resolve Ticket
                    </button>
                  </div>

                  {/* Invoice form */}
                  {showInvoiceForm && (
                    <div className="asi-inline-form">
                      <div className="asi-form-title">Send Invoice to {selectedTicket.userName}</div>
                      <div className="console-field">
                        <label className="console-label">Plan</label>
                        <select
                          value={invoiceTier}
                          onChange={e => setInvoiceTier(e.target.value as any)}
                          className="console-select"
                        >
                          <option value="futures_forex">Futures &amp; Forex VIP</option>
                          <option value="forex_only">Forex Only Pro</option>
                        </select>
                      </div>
                      <div className="console-field">
                        <label className="console-label">Amount (USD/mo)</label>
                        <input
                          value={invoiceAmount}
                          onChange={e => setInvoiceAmount(e.target.value)}
                          className="console-input console-tabular"
                          placeholder="e.g. 297"
                        />
                      </div>
                      <div className="console-field">
                        <label className="console-label">Payment Instructions</label>
                        <textarea
                          value={invoiceInstructions}
                          onChange={e => setInvoiceInstructions(e.target.value)}
                          className="console-textarea"
                          rows={3}
                        />
                      </div>
                      <div className="console-field">
                        <label className="console-label">Bank / Wallet Details (optional)</label>
                        <textarea
                          value={invoiceBankDetails}
                          onChange={e => setInvoiceBankDetails(e.target.value)}
                          className="console-textarea"
                          rows={2}
                          placeholder="e.g. Bank name, account number..."
                        />
                      </div>
                      <div className="console-field">
                        <label className="console-label">Due Date</label>
                        <input
                          type="date"
                          value={invoiceDueDate}
                          onChange={e => setInvoiceDueDate(e.target.value)}
                          className="console-input console-tabular"
                        />
                      </div>
                      <div className="asi-form-actions">
                        <button
                          type="button"
                          className="console-btn console-btn-ghost console-btn-sm"
                          onClick={() => setShowInvoiceForm(false)}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="console-btn console-btn-primary console-btn-sm"
                          onClick={handleSendInvoice}
                          disabled={invoiceLoading}
                        >
                          {invoiceLoading ? 'Sending...' : 'Send Invoice'}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Transfer form */}
                  {showTransferForm && (
                    <div className="asi-inline-form">
                      <div className="asi-form-title">Transfer Ticket to Another Admin</div>
                      <div className="console-field">
                        <label className="console-label">Transfer to</label>
                        <select
                          value={transferTo}
                          onChange={e => {
                            const selected = allAdmins.find(a => a.email === e.target.value);
                            setTransferTo(e.target.value);
                            setTransferToName(selected?.name || '');
                          }}
                          className="console-select"
                        >
                          <option value="">Select admin...</option>
                          {allAdmins.map(a => (
                            <option key={a.email} value={a.email}>{a.name} ({a.role})</option>
                          ))}
                        </select>
                      </div>
                      <div className="console-field">
                        <label className="console-label">Note (optional)</label>
                        <textarea
                          value={transferNote}
                          onChange={e => setTransferNote(e.target.value)}
                          className="console-textarea"
                          rows={2}
                          placeholder="Context for the receiving admin..."
                        />
                      </div>
                      <div className="asi-form-actions">
                        <button
                          type="button"
                          className="console-btn console-btn-ghost console-btn-sm"
                          onClick={() => setShowTransferForm(false)}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="console-btn console-btn-primary console-btn-sm"
                          onClick={handleTransfer}
                          disabled={!transferTo || transferLoading}
                        >
                          {transferLoading ? 'Transferring...' : 'Request Transfer'}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Resolve form */}
                  {showResolveForm && (
                    <div className="asi-inline-form">
                      <div className="asi-form-title">Resolve Ticket</div>
                      <div className="console-field">
                        <label className="console-label">Resolution Note</label>
                        <textarea
                          value={resolveNote}
                          onChange={e => setResolveNote(e.target.value)}
                          className="console-textarea"
                          rows={2}
                          placeholder="Brief resolution summary..."
                        />
                      </div>
                      {selectedTicket.requestedTier && (
                        <label className="asi-form-checkbox">
                          <input
                            type="checkbox"
                            checked={upgradeTier}
                            onChange={e => setUpgradeTier(e.target.checked)}
                          />
                          <span>
                            Confirm user has paid &amp; upgrade tier to {TIER_LABEL[selectedTicket.requestedTier!]}
                          </span>
                        </label>
                      )}
                      <div className="asi-form-actions">
                        <button
                          type="button"
                          className="console-btn console-btn-ghost console-btn-sm"
                          onClick={() => setShowResolveForm(false)}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="console-btn console-btn-success console-btn-sm"
                          onClick={handleResolve}
                          disabled={resolveLoading}
                        >
                          {resolveLoading ? 'Resolving...' : 'Mark as Resolved'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Resolved state */}
              {selectedTicket.status === 'resolved' && (
                <div className="asi-resolved-banner">
                  <div>
                    Resolved by <strong>{selectedTicket.resolvedByName}</strong>{' '}
                    <span className="console-tabular">{timeAgo(selectedTicket.resolvedAt!)}</span>
                  </div>
                  {selectedTicket.resolutionNote && (
                    <div className="asi-notice-note">&ldquo;{selectedTicket.resolutionNote}&rdquo;</div>
                  )}
                  <button
                    type="button"
                    className="console-btn console-btn-sm"
                    style={{ marginTop: 4 }}
                    onClick={() => handleReopen(selectedTicket.id)}
                  >
                    Reopen Ticket
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
