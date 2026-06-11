-- Migration: Create notifications table
-- Requirements: 9.4, 24.1

CREATE TABLE notifications (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    recipient_id    UUID NOT NULL,
    recipient_type  VARCHAR(20) NOT NULL,        -- voter|admin
    channel         VARCHAR(10) NOT NULL,        -- email|sms
    subject         VARCHAR(255),
    body            TEXT NOT NULL,
    status          VARCHAR(20) NOT NULL DEFAULT 'pending',
    sent_at         TIMESTAMPTZ,
    error           TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes for notification processing and querying
CREATE INDEX idx_notif_recipient ON notifications(recipient_id, status);
CREATE INDEX idx_notif_status ON notifications(status) WHERE status = 'pending';
CREATE INDEX idx_notif_channel ON notifications(channel);
CREATE INDEX idx_notif_created_at ON notifications(created_at);

-- Comments for documentation
COMMENT ON TABLE notifications IS 'Queue for email and SMS notifications with delivery tracking';
COMMENT ON COLUMN notifications.recipient_type IS 'Recipient role: voter or admin';
COMMENT ON COLUMN notifications.channel IS 'Delivery channel: email or sms';
COMMENT ON COLUMN notifications.status IS 'Delivery status: pending, sent, or failed';
