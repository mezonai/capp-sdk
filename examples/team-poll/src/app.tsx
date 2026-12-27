import {
  For,
  Show,
  batch,
  createMemo,
  createSignal,
  defineApp,
  type InputHandle,
} from "@mezon/capp-sdk";

export interface PollOption {
  id: string;
  label: string;
  votes: number;
}

interface PersistedPollState {
  question: string;
  sortByVotes: boolean;
  anonymous: boolean;
  options: PollOption[];
}

const DEFAULT_OPTIONS: PollOption[] = [
  { id: "opt_pho", label: "Phở bò", votes: 1 },
  { id: "opt_bun", label: "Bún chả", votes: 2 },
];

export default defineApp({
  setup(ctx) {
    const [question, setQuestion] = createSignal("Team Lunch Vote");
    const [options, setOptions] = createSignal<PollOption[]>(DEFAULT_OPTIONS);
    const [sortByVotes, setSortByVotes] = createSignal(false);
    const [anonymous, setAnonymous] = createSignal(true);
    const [draftOption, setDraftOption] = createSignal("");
    const [viewport, setViewport] = createSignal(ctx.host.viewport);
    const [confirmReset, setConfirmReset] = createSignal(false);
    const [statusMessage, setStatusMessage] = createSignal("");
    const [visibleRange, setVisibleRange] = createSignal<[number, number]>([0, 20]);

    let optionInput: InputHandle | undefined;
    let nextOptionSeq = 1;
    let kvWriteChain = Promise.resolve();

    const persistState = () => {
      const payload: PersistedPollState = {
        question: question(),
        sortByVotes: sortByVotes(),
        anonymous: anonymous(),
        options: options(),
      };
      kvWriteChain = kvWriteChain
        .then(() => ctx.caps.kv.set("poll_state", JSON.stringify(payload)))
        .catch((err) => ctx.log.warn("kv.set failed", { message: String(err) }));
    };

    ctx.onMount(async () => {
      const raw = await ctx.caps.kv.get("poll_state");
      if (!raw) return;
      try {
        const saved = JSON.parse(raw) as Partial<PersistedPollState>;
        batch(() => {
          if (typeof saved.question === "string" && saved.question.length > 0) {
            setQuestion(saved.question);
          }
          if (typeof saved.sortByVotes === "boolean") {
            setSortByVotes(saved.sortByVotes);
          }
          if (typeof saved.anonymous === "boolean") {
            setAnonymous(saved.anonymous);
          }
          if (Array.isArray(saved.options)) {
            setOptions(
              saved.options.filter(
                (o): o is PollOption =>
                  Boolean(o) &&
                  typeof o.id === "string" &&
                  typeof o.label === "string" &&
                  typeof o.votes === "number"
              )
            );
          }
        });
      } catch (err) {
        ctx.log.warn("Failed to parse saved poll_state", { message: String(err) });
      }
    });

    ctx.onHostUpdate((host) => {
      setViewport(host.viewport);
    });

    ctx.onSuspend(async () => {
      await kvWriteChain;
    });

    const totalVotes = createMemo(() =>
      options().reduce((sum, item) => sum + item.votes, 0)
    );

    const displayedOptions = createMemo(() => {
      const list = [...options()];
      if (sortByVotes()) {
        list.sort((a, b) => b.votes - a.votes || a.label.localeCompare(b.label));
      }
      return list;
    });

    const addOption = () => {
      const label = draftOption().trim();
      if (!label) return;
      const id = `opt_custom_${nextOptionSeq++}`;
      batch(() => {
        setOptions((prev) => [...prev, { id, label, votes: 0 }]);
        setDraftOption("");
        setStatusMessage(`Added "${label}"`);
      });
      optionInput?.setValue("");
      persistState();
    };

    const castVote = (id: string) => {
      setOptions((prev) =>
        prev.map((opt) => (opt.id === id ? { ...opt, votes: opt.votes + 1 } : opt))
      );
      persistState();
    };

    const removeOption = (id: string) => {
      setOptions((prev) => prev.filter((opt) => opt.id !== id));
      persistState();
    };

    const resetVotes = () => {
      batch(() => {
        setOptions((prev) => prev.map((opt) => ({ ...opt, votes: 0 })));
        setConfirmReset(false);
        setStatusMessage("Votes reset");
      });
      persistState();
    };

    const shareResults = async (gestureToken: string) => {
      if (!ctx.caps.chat.canPostCard()) return;
      const total = totalVotes();
      const summary = displayedOptions()
        .map((opt) => {
          const pct = total > 0 ? Math.round((opt.votes / total) * 100) : 0;
          return `${opt.label}: ${opt.votes} (${pct}%)`;
        })
        .join(" | ");

      await ctx.caps.chat.postCard(
        {
          title: question(),
          subtitle: anonymous()
            ? `Anonymous poll (${total} total votes)`
            : `Posted by ${ctx.user.displayName} (${total} total votes)`,
          body: summary,
        },
        { gestureToken }
      );
      setStatusMessage("Shared poll results to chat");
    };

    const syncToBackend = async () => {
      try {
        const token = await ctx.caps.auth.getToken({
          audience: "https://polls.example.com",
        });
        const resp = await ctx.caps.net.fetch("https://polls.example.com/v1/polls", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            channelId: ctx.channel.scopedId,
            question: question(),
            anonymous: anonymous(),
            options: options(),
          }),
        });
        setStatusMessage(`Synced (${resp.status})`);
      } catch (err) {
        setStatusMessage(`Sync failed: ${String(err)}`);
      }
    };

    return () => {
      const total = totalVotes();
      const items = displayedOptions();
      const [visStart, visEnd] = visibleRange();

      return (
        <column gap="md" padding="md" surface="card" radius="lg" width="fill">
          <row gap="sm" align="center" width="fill">
            <image src="asset://assets/icon.png" width={24} height={24} />
            <icon name="poll" tone="primary" />
            <text key="title" value={question()} variant="title" tone="primary" />
            <spacer />
            <text
              key="meta"
              value={`${viewport()} · ${total} votes`}
              variant="caption"
              tone="muted"
            />
          </row>

          <divider />

          <row gap="md" align="center" justify="space-between" width="fill">
            <row gap="sm" align="center">
              <switch
                key="sw_sort"
                label="Sort by votes"
                checked={sortByVotes()}
                onChange={(ev) => {
                  setSortByVotes(ev.checked);
                  persistState();
                }}
              />
              <text value="Sort by votes" variant="caption" tone="secondary" />
            </row>
            <row gap="sm" align="center">
              <switch
                key="sw_anon"
                label="Anonymous"
                checked={anonymous()}
                onChange={(ev) => {
                  setAnonymous(ev.checked);
                  persistState();
                }}
              />
              <text value="Anonymous" variant="caption" tone="secondary" />
            </row>
          </row>

          <row gap="sm" align="center" width="fill">
            <input
              key="new_option_input"
              weight={1}
              placeholder="Add poll option..."
              maxLength={80}
              inputRef={(h) => {
                optionInput = h;
              }}
              onChange={(ev) => setDraftOption(ev.value)}
              onSubmit={() => addOption()}
            />
            <button
              key="btn_add"
              label="Add"
              variant="secondary"
              disabled={draftOption().trim().length === 0}
              onPress={() => addOption()}
            />
          </row>

          <Show
            when={items.length > 0}
            fallback={
              <text
                key="empty_state"
                value="No options yet. Add one above."
                variant="body"
                tone="muted"
              />
            }
          >
            <scrollList
              key="options_list"
              width="fill"
              height={220}
              itemCount={items.length}
              estimatedItemSize={48}
              onVisibleRangeChange={(ev) =>
                setVisibleRange([ev.startIndex, ev.endIndex])
              }
            >
              <For each={items}>
                {(opt) => {
                  const pct = total > 0 ? Math.round((opt.votes / total) * 100) : 0;
                  return (
                    <row
                      key={opt.id}
                      gap="sm"
                      align="center"
                      paddingY="xs"
                      width="fill"
                    >
                      <text
                        key={`lbl_${opt.id}`}
                        weight={1}
                        value={`${opt.label} — ${opt.votes} (${pct}%)`}
                        variant="body"
                        tone="primary"
                      />
                      <button
                        key={`vote_${opt.id}`}
                        label="Vote"
                        variant="secondary"
                        onPress={() => castVote(opt.id)}
                      />
                      <button
                        key={`rm_${opt.id}`}
                        label="Remove"
                        variant="danger"
                        onPress={() => removeOption(opt.id)}
                      />
                    </row>
                  );
                }}
              </For>
            </scrollList>
          </Show>

          <Show when={statusMessage().length > 0}>
            <text
              key="status_line"
              value={`${statusMessage()} (rows ${visStart}-${visEnd})`}
              variant="caption"
              tone="muted"
              liveRegion="polite"
            />
          </Show>

          <row gap="sm" justify="space-between" width="fill">
            <row gap="sm">
              <button
                key="btn_share"
                label="Share Results"
                variant="primary"
                disabled={total === 0}
                onPress={(ev) => shareResults(ev.gestureToken)}
              />
              <button
                key="btn_sync"
                label="Sync"
                variant="secondary"
                onPress={() => syncToBackend()}
              />
            </row>
            <button
              key="btn_reset"
              label="Reset"
              variant="danger"
              onPress={() => setConfirmReset(true)}
            />
          </row>

          <modal
            key="reset_modal"
            open={confirmReset()}
            onDismiss={() => setConfirmReset(false)}
          >
            <column gap="md" padding="lg" surface="elevated" radius="md">
              <text
                key="modal_title"
                value="Reset all poll votes to zero?"
                variant="subtitle"
                tone="primary"
              />
              <row gap="sm" justify="end" width="fill">
                <button
                  key="btn_cancel_reset"
                  label="Cancel"
                  variant="secondary"
                  onPress={() => setConfirmReset(false)}
                />
                <button
                  key="btn_confirm_reset"
                  label="Confirm Reset"
                  variant="danger"
                  onPress={() => resetVotes()}
                />
              </row>
            </column>
          </modal>
        </column>
      );
    };
  },
});
