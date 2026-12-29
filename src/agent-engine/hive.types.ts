export type HiveAgentStatus = 'CREATED' | 'INITIALIZING' | 'ACTIVE' | 'BUSY' | 'IDLE' | 'EVALUATING' | 'PROMOTED' | 'DEMOTED' | 'FAILED' | 'SUSPENDED' | 'ARCHIVED';
export type HiveAgentRole = 'MASTER' | 'SUPERVISOR' | 'WORKER';

export type HiveConfig = {
  enabled: boolean;
  developer_mode_required: true;
  max_agents: number;
  max_hierarchy_depth: number;
  max_parent_agents: number;
  max_worker_agents: number;
  max_concurrent_agents: number;
  max_token_budget: number;
  max_execution_time: number;
  supervisor_creation_threshold: number;
  performance_evaluation_enabled: boolean;
  automatic_promotion_enabled: boolean;
  automatic_demotion_enabled: boolean;
  automatic_worker_reassignment_enabled: boolean;
};

export type HiveAgent = {
  id: string;
  name: string;
  role: HiveAgentRole;
  description: string;
  capabilities: string[];
  parentId: string | null;
  status: HiveAgentStatus;
  assignedTasks: string[];
  createdAt: string;
  lastActivityAt: string;
  performanceHistory: Array<{ score: number; at: string }>;
};

export const DEFAULT_HIVE_CONFIG: HiveConfig = {
  enabled: false,
  developer_mode_required: true,
  max_agents: 8,
  max_hierarchy_depth: 2,
  max_parent_agents: 2,
  max_worker_agents: 6,
  max_concurrent_agents: 3,
  max_token_budget: 12000,
  max_execution_time: 120,
  supervisor_creation_threshold: 4,
  performance_evaluation_enabled: true,
  automatic_promotion_enabled: false,
  automatic_demotion_enabled: false,
  automatic_worker_reassignment_enabled: false,
};

