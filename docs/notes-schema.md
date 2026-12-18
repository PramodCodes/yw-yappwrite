# Notes JSON schema

Every exchange with the notes model is JSON in both directions:

- **Extension → model:** the user message is one JSON object, a *request*, that matches a request schema. The extension validates each request before sending it.
- **Model → extension:** the reply must be one JSON object that matches the *reply* schema named in the request's `reply_schema`. Every reply is parsed and validated.

The single source of truth is [`lib/notes-schema.js`](../lib/notes-schema.js). This page shows the same schemas for reference, so if you change one, change the other. The system prompt (`lib/prompts.js`) embeds the schemas, so every provider (Anthropic, OpenAI, Gemini, OpenRouter, LiteLLM, OpenAI-compatible, Ollama) gets the same contract.

| Task | Request schema | Reply schema | Used by |
|---|---|---|---|
| Live update | `notes.append-request/v1` | `notes.new-items/v1` | Live notes while listening |
| Whole-page edit | `notes.refine-request/v1` | `notes.full-page/v1` | Refine box, quick buttons, Rewrite at Stop |

**Refine source.** Settings › 1 · How notes are written › *Refine and rewrite use* decides whether a whole-page edit sends the transcript. **Notes + transcript** (default) includes `transcript_so_far` and the model may add facts from it. **Notes only** leaves `transcript_so_far` out of the request, and the system prompt tells the model to use only `current_notes` and add nothing new. The debug log shows `refine source: …` before each whole-page edit.

## Validation and retry

1. The reply is parsed. A Markdown code fence or a stray sentence around the object is tolerated, but the object itself must be valid JSON.
2. The parsed object is validated against the reply schema: types, required fields, allowed values, no extra fields, and length limits.
3. **If validation fails**, the failure goes to the debug log (WARN, with the errors and the start of the reply) and the panel shows the first error. The request is then sent **once more** with a `format_error` field holding the errors and the start of the rejected reply.
4. If the retry fails too, the panel shows an error and the debug log records it. Nothing from the transcript is lost: the chunk is marked as done only after a valid reply, so the next update tries it again.

This one validation retry is separate from the network retries (up to 3 tries on a timeout, 429, 5xx or a dropped connection), which repeat a call that never returned a reply.

## Testing the retry

In the side panel, open **Debug log** and set **Test** to:
- **invalid reply once:** the next model reply is spoiled on purpose. You should see a `reply failed … validation (attempt 1/2)` WARN, then `reply passed validation on the retry`, and the notes are written.
- **invalid reply twice:** both tries are spoiled. You should see both WARN lines, an ERROR, and the red banner.

The switch resets to *off* once it's used up. Choosing it also ticks **Log full JSON**, which writes every request sent, every raw reply and the accepted reply into the log (no API keys). You can tick it on its own too. Then press **Run test** next to it. This sends one call on a sample transcript and leaves your notes alone. If you choose **Run test** while the switch is *off*, it uses *invalid reply once*. You can also trigger the spoiled call with **Refine** or, during a live session, the next update. Test calls are left out of the benchmark results.

In code: the retry is `completeJSON` in `lib/structured.js`. Validation is `parseReply` / `validate` in `lib/notes-schema.js`.

## Live display while streaming

Replies are still streamed. While a live-update reply arrives, every **complete** item in `items` is rendered at once, so notes still appear live. Half-received items wait for the rest. If the reply then fails validation, the lines already shown are removed before the retry.

## How items become notes

| `type` | Markdown |
|---|---|
| heading | `### text` |
| point | `- text` (`level: 1` indents it under the previous point) |
| decision | `- **Decision:** text` |
| action | `- [ ] **owner**: text (due due)` |
| definition | `- **term**: text` |
| question | `- **Question:** text` |

An empty `items` list means nothing new was worth noting.

## Requests (extension → model)

### notes.append-request/v1

Example:

```json
{
  "task": "append",
  "reply_schema": "notes.new-items/v1",
  "standing_instructions": "Write in English.",
  "names_and_terms": [
    "Yapp Writer"
  ],
  "notes_so_far": "### Budget\n- Q3 budget is $50k",
  "new_transcript": "Priya: I will send the draft by Friday."
}
```

Schema:

```json
{
  "$id": "notes.append-request/v1",
  "type": "object",
  "additionalProperties": false,
  "required": [
    "task",
    "reply_schema",
    "notes_so_far",
    "new_transcript"
  ],
  "properties": {
    "task": {
      "enum": [
        "append"
      ]
    },
    "reply_schema": {
      "enum": [
        "notes.new-items/v1"
      ]
    },
    "standing_instructions": {
      "type": "string",
      "maxLength": 4000,
      "description": "Your standing instructions from Settings (may be empty)."
    },
    "names_and_terms": {
      "type": "array",
      "maxItems": 200,
      "items": {
        "type": "string",
        "minLength": 1,
        "maxLength": 200
      },
      "description": "Spellings to use when the captions mishear a name or term."
    },
    "context": {
      "type": "string",
      "maxLength": 8000,
      "description": "Meeting or lecture context typed in the side panel (may be empty)."
    },
    "notes_so_far": {
      "type": "string",
      "maxLength": 4000,
      "description": "The end of the current notes, to avoid repeating points (\"\" when empty)."
    },
    "new_transcript": {
      "type": "string",
      "minLength": 1,
      "maxLength": 200000,
      "description": "New transcript lines, \"Speaker: text\" per line."
    },
    "format_error": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "errors",
        "previous_reply_start"
      ],
      "description": "Only on a retry: why the previous reply was rejected.",
      "properties": {
        "errors": {
          "type": "array",
          "maxItems": 8,
          "items": {
            "type": "string",
            "minLength": 1
          }
        },
        "previous_reply_start": {
          "type": "string",
          "maxLength": 300
        }
      }
    }
  }
}
```

### notes.refine-request/v1

```json
{
  "$id": "notes.refine-request/v1",
  "type": "object",
  "additionalProperties": false,
  "required": [
    "task",
    "reply_schema",
    "instruction",
    "current_notes"
  ],
  "properties": {
    "task": {
      "enum": [
        "refine"
      ]
    },
    "reply_schema": {
      "enum": [
        "notes.full-page/v1"
      ]
    },
    "standing_instructions": {
      "type": "string",
      "maxLength": 4000,
      "description": "Your standing instructions from Settings (may be empty)."
    },
    "names_and_terms": {
      "type": "array",
      "maxItems": 200,
      "items": {
        "type": "string",
        "minLength": 1,
        "maxLength": 200
      },
      "description": "Spellings to use when the captions mishear a name or term."
    },
    "context": {
      "type": "string",
      "maxLength": 8000,
      "description": "Meeting or lecture context typed in the side panel (may be empty)."
    },
    "instruction": {
      "type": "string",
      "minLength": 1,
      "maxLength": 4000,
      "description": "What to change in the notes."
    },
    "current_notes": {
      "type": "string",
      "maxLength": 45000,
      "description": "The complete current notes in Markdown (\"\" when empty)."
    },
    "transcript_so_far": {
      "type": "string",
      "maxLength": 65000,
      "description": "The transcript so far, \"Speaker: text\" per line. Left out when Settings > Refine and rewrite use is \"Notes only\"."
    },
    "format_error": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "errors",
        "previous_reply_start"
      ],
      "description": "Only on a retry: why the previous reply was rejected.",
      "properties": {
        "errors": {
          "type": "array",
          "maxItems": 8,
          "items": {
            "type": "string",
            "minLength": 1
          }
        },
        "previous_reply_start": {
          "type": "string",
          "maxLength": 300
        }
      }
    }
  }
}
```

## Replies (model → extension)

### notes.new-items/v1

Example:

```json
{
  "items": [
    {
      "type": "heading",
      "text": "Budget"
    },
    {
      "type": "point",
      "text": "Q3 budget is $50k"
    },
    {
      "type": "action",
      "text": "Send the draft",
      "owner": "Priya",
      "due": "Friday"
    }
  ]
}
```

Schema:

```json
{
  "$id": "notes.new-items/v1",
  "type": "object",
  "additionalProperties": false,
  "required": [
    "items"
  ],
  "properties": {
    "items": {
      "type": "array",
      "maxItems": 40,
      "description": "New note items for the new transcript only, in order. Empty when nothing is worth noting.",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "type",
          "text"
        ],
        "properties": {
          "type": {
            "enum": [
              "heading",
              "point",
              "decision",
              "action",
              "definition",
              "question"
            ],
            "description": "What kind of item this is."
          },
          "text": {
            "type": "string",
            "minLength": 1,
            "maxLength": 1000,
            "description": "The note itself, one sentence or short phrase. **bold** allowed."
          },
          "level": {
            "enum": [
              0,
              1
            ],
            "description": "0 = top-level bullet (default), 1 = sub-point of the bullet above."
          },
          "term": {
            "type": "string",
            "maxLength": 120,
            "description": "definition only: the word being defined."
          },
          "owner": {
            "type": "string",
            "maxLength": 120,
            "description": "action only: who will do it."
          },
          "due": {
            "type": "string",
            "maxLength": 120,
            "description": "action only: when, if said."
          }
        }
      }
    }
  }
}
```

### notes.full-page/v1

```json
{
  "$id": "notes.full-page/v1",
  "type": "object",
  "additionalProperties": false,
  "required": [
    "notes"
  ],
  "properties": {
    "notes": {
      "type": "string",
      "minLength": 1,
      "maxLength": 30000,
      "description": "The complete revised notes, in Markdown."
    }
  }
}
```
