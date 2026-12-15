/**
 * Session-scoped grants a user gave with "Allow for session". Keys bind the capability and the
 * canonical target; nothing is persisted, and a revoke takes effect on the next check.
 */
export class SessionGrants {
  /** Process-local authority identity; persisted handles cannot resurrect grants after restart. */
  readonly scopeId = crypto.randomUUID();
  private readonly grants = new Set<string>();
  private revocationGeneration = 0;
  private globalGeneration = 0;
  private readonly capabilityGenerations = new Map<string, number>();
  get generation(): number {
    return this.revocationGeneration;
  }
  /** Unrelated capability revocations do not invalidate a pending approval. */
  generationFor(capability: string): number {
    return this.capabilityGenerations.get(capability) ?? this.globalGeneration;
  }
  private readonly children = new Set<SessionGrants>();

  private key(capability: string, target: string): string {
    return `${capability}\0${target}`;
  }

  has(capability: string, target: string): boolean {
    return this.grants.has(this.key(capability, target));
  }

  grant(capability: string, target: string): void {
    this.grants.add(this.key(capability, target));
  }

  revoke(capability: string, target: string): void {
    this.capabilityGenerations.set(capability, ++this.revocationGeneration);
    this.grants.delete(this.key(capability, target));
    for (const child of this.children) child.revoke(capability, target);
  }

  list(): {capability: string; target: string}[] {
    return [...this.grants].map(entry => {
      const [capability, target] = entry.split('\0');
      return {capability: capability!, target: target!};
    });
  }

  clear(capability?: string): void {
    const generation = ++this.revocationGeneration;
    if (capability === undefined) {
      this.globalGeneration = generation;
      this.capabilityGenerations.clear();
      this.grants.clear();
    } else {
      this.capabilityGenerations.set(capability, generation);
      for (const entry of this.grants) if (entry.startsWith(`${capability}\0`)) this.grants.delete(entry);
    }
    for (const child of this.children) child.clear(capability);
  }

  /**
   * Create a child grant scope for a subagent (Wave 2 S5a): inherits ONLY `fs.read` grants from
   * this parent, never command, write, network or sandbox-escalation grants. Revoking or clearing
   * the parent also revokes/clears the child.
   */
  createChild(): SessionGrants {
    const child = new ChildSessionGrants(this);
    this.children.add(child);
    return child;
  }
}

export class ChildSessionGrants extends SessionGrants {
  constructor(private readonly parent: SessionGrants) {
    super();
  }

  override has(capability: string, target: string): boolean {
    if (super.has(capability, target)) return true;
    if (capability === 'fs.read') return this.parent.has('fs.read', target);
    return false;
  }
}
