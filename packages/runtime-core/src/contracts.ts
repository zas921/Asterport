/** Protocol version supported by this local M0 admission gate. */
export const RUNTIME_CONTRACT_VERSION = 1 as const;

export type InputKind = "text" | "image" | "file" | "json";
export type ToolInterception = "all" | "partial" | "none";
export type Cancellation = "cooperative" | "managed_process" | "request_only";
export type ModelGateway = "verified" | "unsupported";
export type UsageReporting = "reported" | "estimated" | "unknown";
export type ModelPolicy = "gateway_required" | "allow_external";

export interface RuntimeCapabilities {
  readonly inputKinds: readonly InputKind[];
  readonly structuredOutput: boolean;
  readonly eventReplay: boolean;
  readonly additionalInput: boolean;
  readonly nativePause: boolean;
  readonly nativeCheckpoint: boolean;
  readonly nativeResume: boolean;
  readonly toolInterception: ToolInterception;
  /** Process management is not proof that every side effect has stopped. */
  readonly cancellation: Cancellation;
  readonly modelGateway: ModelGateway;
  /** Reported usage alone does not establish a hard spending limit. */
  readonly usage: UsageReporting;
}

/**
 * An approved deployment registry record, not a runtime's self-description.
 * The trusted caller must obtain deploymentApproved, tested capabilities and
 * conformanceReportRef from its own registry. Shape validation cannot prove
 * their provenance or verify the contents of the referenced report.
 */
export interface RuntimeDescriptor {
  readonly runtimeId: string;
  readonly runtimeVersion: string;
  readonly adapterVersion: string;
  readonly contractVersion: typeof RUNTIME_CONTRACT_VERSION;
  readonly deploymentApproved: boolean;
  readonly conformanceReportRef: string;
  readonly capabilities: RuntimeCapabilities;
}

/** Requirements and policy derived from trusted task/deployment configuration. */
export interface RuntimeRequirements {
  /** Empty means that this task imposes no input modality requirement. */
  readonly inputKinds: readonly InputKind[];
  readonly modelPolicy: ModelPolicy;
  /** Only relevant when allow_external permits an unverified gateway path. */
  readonly externalExecutionApproved: boolean;
  readonly needsStructuredOutput: boolean;
  readonly needsAdditionalInput: boolean;
  readonly needsNativeResume: boolean;
  readonly needsToolInterception: boolean;
}

export type AdmissionReasonCode =
  | "INVALID_DESCRIPTOR"
  | "INVALID_REQUIREMENTS"
  | "DEPLOYMENT_NOT_APPROVED"
  | "MODEL_GATEWAY_REQUIRED"
  | "EXTERNAL_EXECUTION_NOT_APPROVED"
  | "INPUT_KIND_UNSUPPORTED"
  | "STRUCTURED_OUTPUT_UNSUPPORTED"
  | "ADDITIONAL_INPUT_UNSUPPORTED"
  | "NATIVE_RESUME_UNSUPPORTED"
  | "TOOL_INTERCEPTION_REQUIRED";

export interface AdmissionReason {
  code: AdmissionReasonCode;
  message: string;
}

export interface AdmissionDecision {
  allowed: boolean;
  reasons: AdmissionReason[];
}
