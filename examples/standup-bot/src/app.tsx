import { defineApp, createSignal, For } from "@mezon/miniapp-sdk";

interface StandupEntry {
  id: string;
  label: string;
}

export default defineApp({
  setup(ctx) {
    const [count, setCount] = createSignal(0);
    const [note, setNote] = createSignal("");
    const [entries] = createSignal<StandupEntry[]>([
      { id: "blockers", label: "Cleared Blockers" },
      { id: "reviews", label: "PRs Reviewed" },
    ]);

    let kvWriteChain = Promise.resolve();
    const persistCount = (next: number) => {
      kvWriteChain = kvWriteChain
        .then(() => ctx.caps.kv.set("count", String(next)))
        .catch((err) => ctx.log.warn("kv.set failed", { message: String(err) }));
    };

    ctx.onMount(async () => {
      const saved = await ctx.caps.kv.get("count");
      if (saved !== null) {
        const parsed = Number(saved);
        if (Number.isFinite(parsed)) setCount(parsed);
      }
    });

    const handleIncrement = (delta: number) => {
      const next = count() + delta;
      setCount(next);
      persistCount(next);
    };

    const handleShare = async (gestureToken: string) => {
      if (!ctx.caps.chat.canPostCard()) return;
      await ctx.caps.chat.postCard(
        {
          title: "Standup Progress",
          subtitle: `${ctx.user.displayName}: ${count()} items completed`,
          body: note().trim() || undefined,
        },
        { gestureToken }
      );
    };

    return () => (
      <column gap="md" padding="md" surface="card" radius="lg" width="fill">
        <row justify="space-between" align="center" width="fill">
          <text key="counter" value={`Count: ${count()}`} variant="title" tone="primary" />
          <text
            key="viewport"
            value={ctx.host.viewport === "compact" ? "Compact" : "Regular"}
            variant="caption"
            tone="muted"
          />
        </row>

        <input
          key="note_input"
          placeholder="Add standup note..."
          maxLength={200}
          onChange={(ev) => setNote(ev.value)}
        />

        <row gap="sm" width="fill">
          <For each={entries()}>
            {(item) => (
              <button
                key={item.id}
                label={`+1 ${item.label}`}
                variant="secondary"
                onPress={() => handleIncrement(1)}
              />
            )}
          </For>
        </row>

        <button
          key="btn_share"
          label="Share to Chat"
          variant="primary"
          disabled={count() === 0}
          onPress={(ev) => handleShare(ev.gestureToken)}
        />
      </column>
    );
  },
});
