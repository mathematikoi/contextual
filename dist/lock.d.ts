export declare function withFileLock<T>(dir: string, fn: () => Promise<T> | T): Promise<T>;
