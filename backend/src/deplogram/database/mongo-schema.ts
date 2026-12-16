/** Database-level layout for the MongoDB/Atlas persistence layer. */
export type MongoIndexDefinition = {
  keys: Record<string, 1 | -1>;
  options?: Record<string, unknown>;
};

/**
 * Application documents stay typed in database.ts; this module owns the
 * collection boundaries and indexes used by MongoDB for consistency and speed.
 */
export const MONGO_SCHEMA: Record<string, MongoIndexDefinition[]> = {
  users: [{ keys: { email: 1 }, options: { unique: true, name: 'users_email_unique' } }, { keys: { lastActiveAt: -1 }, options: { name: 'users_last_active' } }],
  workspaces: [{ keys: { ownerId: 1 }, options: { name: 'workspaces_owner' } }, { keys: { lastActiveAt: -1 }, options: { name: 'workspaces_last_active' } }],
  workspaceOfUser: [
    { keys: { userId: 1 }, options: { unique: true, name: 'workspace_of_user_user_unique' } },
    { keys: { workspaceId: 1 }, options: { unique: true, name: 'workspace_of_user_workspace_unique' } },
  ],
  sessions: [
    { keys: { id: 1 }, options: { unique: true, name: 'sessions_id_unique' } },
    { keys: { userId: 1, revokedAt: 1 }, options: { name: 'sessions_user_revoked' } },
    { keys: { lastActiveAt: -1 }, options: { name: 'sessions_last_active' } },
  ],
  projects: [
    { keys: { workspaceId: 1, id: 1 }, options: { unique: true, name: 'projects_workspace_id_unique' } },
    { keys: { workspaceId: 1, updatedAt: -1 }, options: { name: 'projects_workspace_updated' } },
  ],
  deployments: [
    { keys: { id: 1 }, options: { name: 'deployments_id_lookup' } },
    { keys: { projectId: 1, trigger: 1, 'commit.sha': 1 }, options: { name: 'deployments_git_commit_lookup' } },
    { keys: { projectId: 1, durationSeconds: 1, id: 1 }, options: { name: 'deployments_project_duration' } },
    { keys: { projectId: 1, createdAt: -1 }, options: { name: 'deployments_project_created' } },
    { keys: { projectId: 1, live: 1 }, options: { name: 'deployments_project_live' } },
    { keys: { state: 1, reconcileAfter: 1, createdAt: 1 }, options: { name: 'deployments_pending_reconciliation' } },
  ],
  repositories: [
    { keys: { userId: 1, id: 1 }, options: { unique: true, name: 'repositories_user_id_unique' } },
    { keys: { userId: 1, updatedAt: -1 }, options: { name: 'repositories_user_updated' } },
  ],
  branches: [{ keys: { repositoryId: 1, name: 1 }, options: { unique: true, name: 'branches_repository_name_unique' } }],
  activity: [{ keys: { workspaceId: 1, at: -1 }, options: { name: 'activity_workspace_at' } }],
  requests: [
    { keys: { recordedAt: 1 }, options: { name: 'requests_retention', expireAfterSeconds: 61 * 86400 } },
    { keys: { deploymentId: 1, at: -1 }, options: { name: 'requests_deployment_at' } },
    { keys: { projectId: 1, at: -1 }, options: { name: 'requests_project_at' } },
  ],
  pads: [{ keys: { userId: 1, updatedAt: -1 }, options: { name: 'pads_user_updated' } }],
  codepadDeploySources: [
    { keys: { projectId: 1 }, options: { name: 'codepad_sources_project' } },
    { keys: { userId: 1 }, options: { name: 'codepad_sources_owner' } },
  ],
  runs: [{ keys: { padId: 1, createdAt: -1 }, options: { name: 'runs_pad_created' } }],
  codepad_resource_samples: [{ keys: { padId: 1, source: 1, at: 1 }, options: { name: 'codepad_samples_pad_source_at' } }],
  storage_items: [
    { keys: { path: 1 }, options: { unique: true, name: 'storage_items_path_unique' } },
    { keys: { kind: 1, createdAt: -1 }, options: { name: 'storage_items_kind_created' } },
    { keys: { objectKey: 1 }, options: { name: 'storage_items_object_key', unique: true, sparse: true } },
  ],
  storage_object_gc: [{ keys: { after: 1 }, options: { name: 'storage_object_gc_due' } }],
  webhookEndpoints: [{ keys: { url: 1 }, options: { unique: true, name: "webhook_capture_url" } }],
  webhookRequests: [{ keys: { workspaceId: 1, receivedAt: -1 }, options: { name: "webhook_requests_workspace_received" } }],
  storage_links: [
    { keys: { token: 1 }, options: { unique: true, name: 'storage_links_token_unique' } },
    { keys: { itemId: 1 }, options: { name: 'storage_links_item' } },
  ],
  infrastructureResources: [
    { keys: { workspaceId: 1, kind: 1, legacyResourceId: 1 }, options: { unique: true, name: 'infrastructure_resources_workspace_kind_legacy_unique', partialFilterExpression: { legacyResourceId: { $type: 'string' } } } },
    { keys: { workspaceId: 1, createdAt: -1 }, options: { name: 'infrastructure_resources_workspace_created' } },
  ],
  infrastructureSshKeys: [{ keys: { workspaceId: 1, fingerprint: 1 }, options: { unique: true, name: 'ssh_keys_workspace_fingerprint_unique' } }],
  infrastructureTenantMappings: [
    { keys: { legacyUserId: 1 }, options: { unique: true, name: 'tenant_mappings_legacy_user_unique' } },
    { keys: { workspaceId: 1 }, options: { unique: true, name: 'tenant_mappings_workspace_unique' } },
  ],
  infrastructureOrganizationMappings: [
    { keys: { legacyOrganizationId: 1 }, options: { unique: true, name: 'organization_mappings_legacy_unique' } },
    { keys: { workspaceId: 1 }, options: { unique: true, name: 'organization_mappings_workspace_unique' } },
  ],
};
