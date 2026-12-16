/**
 * Các grant phạm vi phiên người dùng cấp qua "Cho phép cả phiên". Khoá gắn chặt capability và
 * đích chuẩn hoá; không lưu ra đĩa, và lệnh thu hồi có hiệu lực ngay ở lần kiểm tra kế tiếp.
 */
export class SessionGrants {
  /** Định danh thẩm quyền nội bộ tiến trình; handle lưu trữ không thể phục hồi grant sau khi khởi động lại. */
  readonly scopeId = crypto.randomUUID();
  private readonly grants = new Set<string>();
  private revocationGeneration = 0;
  private globalGeneration = 0;
  private readonly capabilityGenerations = new Map<string, number>();
  get generation(): number {
    return this.revocationGeneration;
  }
  /** Thu hồi các capability không liên quan sẽ không làm vô hiệu yêu cầu duyệt đang chờ. */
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
   * Tạo phạm vi grant con cho subagent (Wave 2 S5a): CHỈ kế thừa grant `fs.read` từ phiên cha,
   * không bao giờ kế thừa grant lệnh, ghi, mạng hay vượt sandbox. Thu hồi hoặc xoá grant của cha
   * cũng thu hồi/xoá tương ứng ở con.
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
