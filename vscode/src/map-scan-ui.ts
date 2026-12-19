/** The webview returns an index into a host-owned choice, never CLI arguments or paths. */
interface Item { label: string; description?: string; disabled?: boolean }
interface Prompt { title: string; placeHolder?: string }
type Answer = { index?: unknown; value?: unknown };
type Step = { kind: string; title: string; detail?: string; items?: Item[]; buttons?: string[]; phase?: string };

export class ScanUI {
    private serial = 0;
    private ready = false;
    private current?: Step;
    private resolve?: (answer: Answer) => void;
    private stop?: AbortController;
    private disposed = false;
    private history: string[] = [];
    private started = 0;
    constructor(private readonly post: (value: unknown) => Thenable<boolean>,
        readonly confirmReset: (message: string, detail: string) => Promise<boolean>) {}

    connect() {
        this.ready = true;
        this.publish();
    }
    get active() { return !this.disposed; }

    private publish() {
        if (this.ready && this.current && !this.disposed)
            void this.post({ type: "scanStep", serial: this.serial, ...this.current, history: this.history,
                started: this.started, cancellable: !!this.stop });
    }

    answer(message: Answer & { serial?: unknown }) {
        if (message.serial !== this.serial) return;
        if (this.stop && message.index === 0) this.stop.abort();
        if (!this.resolve) return;
        const resolve = this.resolve;
        this.resolve = undefined;
        resolve(message);
    }

    private ask(step: Step) {
        if (this.disposed) return Promise.resolve<Answer>({});
        this.serial++;
        this.current = step;
        return new Promise<Answer>(resolve => {
            this.resolve = resolve;
            this.publish();
        });
    }

    async pick<T extends Item>(items: T[], prompt: Prompt) {
        const { index } = await this.ask({ kind: "choice", title: prompt.title, detail: prompt.placeHolder,
            items: items.map(({ label, description, disabled }) => ({ label, description, disabled })) });
        const item = typeof index === "number" && Number.isSafeInteger(index) ? items[index] : undefined;
        if (item && !item.disabled) return item;
    }

    async input(options: { title: string; prompt: string; validateInput: (s: string) => string | undefined }) {
        let detail = options.prompt;
        while (this.active) {
            const { value } = await this.ask({ kind: "input", title: options.title, detail });
            if (typeof value !== "string") return;
            const error = options.validateInput(value);
            if (!error) return value;
            detail = error;
        }
    }

    async message(title: string, detail: string, ...buttons: string[]) {
        const { index } = await this.ask({ kind: buttons.length === 1 ? "preview" : "review", title, detail, buttons });
        return typeof index === "number" && Number.isSafeInteger(index) ? buttons[index] : undefined;
    }

    async editorRequest<T>(round: number, provider: string, channel: string, detail: string | undefined,
        run: (signal: AbortSignal) => Promise<T>) {
        this.serial++;
        this.stop = new AbortController();
        this.current = { kind: "running", title: "Waiting for " + provider + " · Request " + round, phase: channel, detail };
        this.publish();
        try { return await run(this.stop.signal); }
        finally { this.stop = undefined; }
    }

    progress(title: string, detail = "", phase = "Local scan") {
        // Progress and prompts arrive on different pipes and can cross.
        if (this.stop) return;
        if (this.current?.kind !== "running") {
            this.started = Date.now();
            this.history = [];
        }
        if (this.current?.kind === "running" && this.current.title !== title)
            this.history = [...this.history.slice(-5), this.current.title];
        this.current = { kind: "running", title, detail, phase };
        this.publish();
    }

    end(kind: "done" | "error" | "close", title = "", detail = "", button?: string) {
        this.stop?.abort();
        this.stop = undefined;
        this.current = { kind, title, detail, ...(button ? { buttons: [button] } : {}) };
        this.publish();
        this.history = [];
        this.started = 0;
    }

    dispose() {
        this.disposed = true;
        this.stop?.abort();
        this.answer({ serial: this.serial });
    }
}
