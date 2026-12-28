import { useCallback, useRef, useState } from "react";
import {
  createIntentActionController,
  type AnyIntentPreview,
  type IntentActionController,
  type IntentActionExecutionContext,
  type IntentActionOptions,
  type IntentActionState,
  type IntentActionStatus,
} from "../intent.js";

export {
  createIntentActionController,
  type AnyIntentPreview,
  type IntentActionController,
  type IntentActionExecutionContext,
  type IntentActionOptions as UseIntentActionOptions,
  type IntentActionState,
  type IntentActionStatus,
};

/**
 * Headless React hook for Muabase checkout and consequential actions.
 * Enforces deterministic pre-flight `IntentPreview` / `IntentBundlePreview` review,
 * exact-integer USD flow formatting, and optional WebAuthn passkey step-up without
 * imposing any UI components or styles.
 */
export function useIntentAction<
  TInput,
  TPreview extends AnyIntentPreview,
  TResult,
>(options: IntentActionOptions<TInput, TPreview, TResult>) {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const [state, setState] = useState<IntentActionState<TPreview, TResult>>({
    status: "idle",
    preview: null,
    formattedFlows: [],
    result: null,
    error: null,
    requiresStepUp: options.requiresStepUp ?? false,
  });

  const controllerRef = useRef<IntentActionController<TInput, TPreview, TResult> | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createIntentActionController<TInput, TPreview, TResult>(
      {
        buildPreview: (input) => optionsRef.current.buildPreview(input),
        execute: (input, ctx) => optionsRef.current.execute(input, ctx),
        requiresStepUp: options.requiresStepUp,
        signStepUp: (preview) => {
          if (!optionsRef.current.signStepUp) {
            return Promise.reject(
              new Error(
                "Step-up signing required for consequential action, but signStepUp callback was not provided",
              ),
            );
          }
          return optionsRef.current.signStepUp(preview);
        },
        flowDecimals: options.flowDecimals,
        onConfirmed: (res, prev) => optionsRef.current.onConfirmed?.(res, prev),
        onError: (err) => optionsRef.current.onError?.(err),
      },
      setState,
    );
  }

  const prepare = useCallback(
    (input: TInput) => controllerRef.current!.prepare(input),
    [],
  );
  const confirm = useCallback(() => controllerRef.current!.confirm(), []);
  const reset = useCallback(() => controllerRef.current!.reset(), []);

  return {
    ...state,
    prepare,
    confirm,
    reset,
  };
}
