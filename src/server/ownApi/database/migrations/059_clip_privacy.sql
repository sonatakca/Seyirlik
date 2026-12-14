-- Existing links stay shared. The owner is provisioned explicitly by ID,
-- never inferred from a username, registration order or an admin role.
ALTER TABLE clips ADD COLUMN is_private boolean NOT NULL DEFAULT false;

CREATE TABLE clip_site_owner (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  user_id uuid NOT NULL REFERENCES native_users(id) ON DELETE CASCADE
);
