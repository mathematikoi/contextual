export interface PluginBundleOptions {
    /** Marketplace root. */
    root: string;
    /** Absolute path to this contextual checkout (contains dist/). */
    contextualRoot: string;
    version?: string;
    targets?: string[];
}
export interface PluginBundle {
    root: string;
    pluginDir: string;
    files: string[];
    /** The engine mounted inside the plugin, so the bundle is relocatable. */
    engine: {
        dist: string;
        packages: number;
    };
    install: {
        harness: string;
        label: string;
        commands: string[];
    }[];
}
/** Package root: src/plugin.ts or dist/plugin.js both sit one level below it. */
export declare function packageRoot(): string;
export declare function writePluginBundle(opts: PluginBundleOptions): PluginBundle;
/** `ctx plugin install [--root dir] [--target id[,id]] [--contextual-root dir] [--json]` */
export declare function pluginCommand(args: string[]): Promise<void>;
