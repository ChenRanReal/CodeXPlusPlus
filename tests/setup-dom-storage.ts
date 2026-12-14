/**
 * DOM 测试环境的 Storage 兜底。
 *
 * Node 在 globalThis 上暴露了 localStorage / sessionStorage 访问器；未传
 * --localstorage-file 时访问返回 undefined。vitest 往 Node 全局复制 window
 * 属性时，只覆盖“全局已存在且在白名单内”的键，而这两个键不在白名单，所以
 * 较新的 Node 上 jsdom / happy-dom 的 Storage 会被跳过，
 * window.localStorage 变成 undefined。
 *
 * 这里在 DOM 环境补一个内存实现，让测试不依赖运行时 Node 版本；环境已经提供
 * 真实实现（Node 24，或未来 vitest 修复后）时不做任何事。
 */

/** 满足 DOM Storage 接口的最小内存实现。 */
class MemoryStorage implements Storage {
  readonly #values = new Map<string, string>();

  /** 已保存键的数量。 */
  get length(): number {
    return this.#values.size;
  }

  /** 清空全部键值。 */
  clear(): void {
    this.#values.clear();
  }

  /** 读取指定键；不存在时返回 null。 */
  getItem(key: string): string | null {
    return this.#values.get(key) ?? null;
  }

  /** 返回指定位置的键。 */
  key(index: number): string | null {
    return [...this.#values.keys()][index] ?? null;
  }

  /** 删除指定键。 */
  removeItem(key: string): void {
    this.#values.delete(key);
  }

  /** 写入字符串值，与浏览器 Storage 一样按字符串保存。 */
  setItem(key: string, value: string): void {
    this.#values.set(String(key), String(value));
  }
}

/**
 * 在缺少 Storage 的 DOM 环境里安装内存实现。
 *
 * @param name 需要兜底的存储属性名。
 */
function ensureStorage(name: "localStorage" | "sessionStorage"): void {
  // node 环境的测试没有 window，不应该凭空获得浏览器存储。
  if (typeof window === "undefined") return;
  // 读取探测会触发 Node 的一次 ExperimentalWarning，属预期输出。
  if (Reflect.get(globalThis, name) !== undefined) return;
  Object.defineProperty(globalThis, name, {
    value: new MemoryStorage(),
    configurable: true,
    writable: true,
  });
}

ensureStorage("localStorage");
ensureStorage("sessionStorage");
