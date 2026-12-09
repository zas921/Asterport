import { RUNTIME_CONTRACT_VERSION } from "./contracts.ts";
import type {
  AdmissionDecision,
  AdmissionReason,
  AdmissionReasonCode,
  InputKind,
  RuntimeCapabilities,
  RuntimeDescriptor,
  RuntimeRequirements,
} from "./contracts.ts";

type ValidationCode = "INVALID_DESCRIPTOR" | "INVALID_REQUIREMENTS";
type Fields = Record<string, unknown>;

const INPUT_KINDS = ["text", "image", "file", "json"] as const;
const DESCRIPTOR_FIELDS = [
  "runtimeId", "runtimeVersion", "adapterVersion", "contractVersion",
  "deploymentApproved", "conformanceReportRef", "capabilities",
] as const;
const CAPABILITY_FIELDS = [
  "inputKinds", "structuredOutput", "eventReplay", "additionalInput",
  "nativePause", "nativeCheckpoint", "nativeResume", "toolInterception",
  "cancellation", "modelGateway", "usage",
] as const;
const REQUIREMENT_FIELDS = [
  "inputKinds", "modelPolicy", "externalExecutionApproved",
  "needsStructuredOutput", "needsAdditionalInput", "needsNativeResume",
  "needsToolInterception",
] as const;

class Validator {
  readonly reasons: AdmissionReason[] = [];
  readonly code: ValidationCode;

  constructor(code: ValidationCode) {
    this.code = code;
  }

  invalid(path: string, expectation: string): undefined {
    this.reasons.push({ code: this.code, message: `${path}: ${expectation}.` });
    return undefined;
  }

  object(value: unknown, path: string, keys: readonly string[]): Fields | undefined {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return this.invalid(path, "expected a plain object");
    }
    // Registry inputs are data. Do not evaluate accessors supplied as metadata.
    try {
      const prototype = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null) {
        return this.invalid(path, "expected a plain object");
      }
      const fields: Fields = Object.create(null) as Fields;
      for (const key of Reflect.ownKeys(value)) {
        if (typeof key !== "string" || !keys.includes(key)) {
          this.invalid(path, "unknown fields are not supported");
          continue;
        }
        const property = Object.getOwnPropertyDescriptor(value, key);
        if (!property || !("value" in property)) {
          this.invalid(`${path}.${key}`, "expected a data property");
          continue;
        }
        fields[key] = property.value;
      }
      return fields;
    } catch {
      return this.invalid(path, "metadata could not be inspected");
    }
  }

  string(value: unknown, path: string): string | undefined {
    return typeof value === "string" && value.trim().length > 0
      ? value
      : this.invalid(path, "expected a non-empty string");
  }

  boolean(value: unknown, path: string): boolean | undefined {
    return typeof value === "boolean"
      ? value
      : this.invalid(path, "expected a boolean");
  }

  choice<T extends string>(
    value: unknown, path: string, choices: readonly T[],
  ): T | undefined {
    return typeof value === "string" && choices.includes(value as T)
      ? value as T
      : this.invalid(path, `expected one of ${choices.join(", ")}`);
  }

  inputKinds(value: unknown, path: string, allowEmpty: boolean): InputKind[] | undefined {
    if (!Array.isArray(value) || (!allowEmpty && value.length === 0)) {
      return this.invalid(path, allowEmpty ? "expected an array" : "expected a non-empty array");
    }
    const kinds: InputKind[] = [];
    const reasonCount = this.reasons.length;
    for (let index = 0; index < value.length; index += 1) {
      const item = this.choice(value[index], `${path}[${index}]`, INPUT_KINDS);
      if (item !== undefined) {
        if (kinds.includes(item)) this.invalid(path, "duplicate input kinds are not supported");
        else kinds.push(item);
      }
    }
    return this.reasons.length === reasonCount ? kinds : undefined;
  }
}

function parseCapabilities(value: unknown, validator: Validator): RuntimeCapabilities | undefined {
  const path = "descriptor.capabilities";
  const fields = validator.object(value, path, CAPABILITY_FIELDS);
  if (!fields) return undefined;

  const inputKinds = validator.inputKinds(fields.inputKinds, `${path}.inputKinds`, false);
  const structuredOutput = validator.boolean(fields.structuredOutput, `${path}.structuredOutput`);
  const eventReplay = validator.boolean(fields.eventReplay, `${path}.eventReplay`);
  const additionalInput = validator.boolean(fields.additionalInput, `${path}.additionalInput`);
  const nativePause = validator.boolean(fields.nativePause, `${path}.nativePause`);
  const nativeCheckpoint = validator.boolean(fields.nativeCheckpoint, `${path}.nativeCheckpoint`);
  const nativeResume = validator.boolean(fields.nativeResume, `${path}.nativeResume`);
  const toolInterception = validator.choice(fields.toolInterception, `${path}.toolInterception`, ["all", "partial", "none"] as const);
  const cancellation = validator.choice(fields.cancellation, `${path}.cancellation`, ["cooperative", "managed_process", "request_only"] as const);
  const modelGateway = validator.choice(fields.modelGateway, `${path}.modelGateway`, ["verified", "unsupported"] as const);
  const usage = validator.choice(fields.usage, `${path}.usage`, ["reported", "estimated", "unknown"] as const);

  if (nativeResume === true && nativeCheckpoint === false) {
    validator.invalid(`${path}.nativeResume`, "native resume requires native checkpoints");
  }
  if (
    inputKinds === undefined || structuredOutput === undefined || eventReplay === undefined ||
    additionalInput === undefined || nativePause === undefined || nativeCheckpoint === undefined ||
    nativeResume === undefined || toolInterception === undefined || cancellation === undefined ||
    modelGateway === undefined || usage === undefined
  ) return undefined;
  return {
    inputKinds, structuredOutput, eventReplay, additionalInput, nativePause,
    nativeCheckpoint, nativeResume, toolInterception, cancellation, modelGateway, usage,
  };
}

function parseDescriptor(value: unknown, validator: Validator): RuntimeDescriptor | undefined {
  const fields = validator.object(value, "descriptor", DESCRIPTOR_FIELDS);
  if (!fields) return undefined;
  const runtimeId = validator.string(fields.runtimeId, "descriptor.runtimeId");
  const runtimeVersion = validator.string(fields.runtimeVersion, "descriptor.runtimeVersion");
  const adapterVersion = validator.string(fields.adapterVersion, "descriptor.adapterVersion");
  const deploymentApproved = validator.boolean(fields.deploymentApproved, "descriptor.deploymentApproved");
  const conformanceReportRef = validator.string(fields.conformanceReportRef, "descriptor.conformanceReportRef");
  const capabilities = parseCapabilities(fields.capabilities, validator);
  if (fields.contractVersion !== RUNTIME_CONTRACT_VERSION) {
    validator.invalid("descriptor.contractVersion", `expected supported version ${RUNTIME_CONTRACT_VERSION}`);
  }
  if (
    validator.reasons.length > 0 || runtimeId === undefined || runtimeVersion === undefined ||
    adapterVersion === undefined || deploymentApproved === undefined ||
    conformanceReportRef === undefined || capabilities === undefined
  ) return undefined;
  return {
    runtimeId, runtimeVersion, adapterVersion, contractVersion: RUNTIME_CONTRACT_VERSION,
    deploymentApproved, conformanceReportRef, capabilities,
  };
}

function parseRequirements(value: unknown, validator: Validator): RuntimeRequirements | undefined {
  const fields = validator.object(value, "requirements", REQUIREMENT_FIELDS);
  if (!fields) return undefined;
  const inputKinds = validator.inputKinds(fields.inputKinds, "requirements.inputKinds", true);
  const modelPolicy = validator.choice(fields.modelPolicy, "requirements.modelPolicy", ["gateway_required", "allow_external"] as const);
  const externalExecutionApproved = validator.boolean(fields.externalExecutionApproved, "requirements.externalExecutionApproved");
  const needsStructuredOutput = validator.boolean(fields.needsStructuredOutput, "requirements.needsStructuredOutput");
  const needsAdditionalInput = validator.boolean(fields.needsAdditionalInput, "requirements.needsAdditionalInput");
  const needsNativeResume = validator.boolean(fields.needsNativeResume, "requirements.needsNativeResume");
  const needsToolInterception = validator.boolean(fields.needsToolInterception, "requirements.needsToolInterception");
  if (
    validator.reasons.length > 0 || inputKinds === undefined || modelPolicy === undefined ||
    externalExecutionApproved === undefined || needsStructuredOutput === undefined ||
    needsAdditionalInput === undefined || needsNativeResume === undefined || needsToolInterception === undefined
  ) return undefined;
  return {
    inputKinds, modelPolicy, externalExecutionApproved, needsStructuredOutput,
    needsAdditionalInput, needsNativeResume, needsToolInterception,
  };
}

/**
 * Fail-closed admission from trusted registry/policy data. This does not verify
 * report files, authenticate callers, execute a runtime, enforce spending or
 * confirm process termination. Unknown fields are rejected for contract v1.
 */
export function assessRuntime(descriptor: unknown, requirements: unknown): AdmissionDecision {
  const descriptorValidator = new Validator("INVALID_DESCRIPTOR");
  const requirementsValidator = new Validator("INVALID_REQUIREMENTS");
  let runtime: RuntimeDescriptor | undefined;
  let requested: RuntimeRequirements | undefined;
  try {
    runtime = parseDescriptor(descriptor, descriptorValidator);
  } catch {
    descriptorValidator.invalid("descriptor", "metadata could not be inspected");
  }
  try {
    requested = parseRequirements(requirements, requirementsValidator);
  } catch {
    requirementsValidator.invalid("requirements", "metadata could not be inspected");
  }
  const reasons = [...descriptorValidator.reasons, ...requirementsValidator.reasons];
  if (!runtime || !requested || reasons.length > 0) return { allowed: false, reasons };

  const reject = (code: AdmissionReasonCode, message: string): void => {
    reasons.push({ code, message });
  };
  const capabilities = runtime.capabilities;
  if (!runtime.deploymentApproved) {
    reject("DEPLOYMENT_NOT_APPROVED", "The deployment registry has not approved this runtime.");
  }
  if (capabilities.modelGateway !== "verified") {
    if (requested.modelPolicy === "gateway_required") {
      reject("MODEL_GATEWAY_REQUIRED", "This task requires a verified model gateway path.");
    } else if (!requested.externalExecutionApproved) {
      reject("EXTERNAL_EXECUTION_NOT_APPROVED", "External model execution has not been explicitly approved.");
    }
  }
  for (const inputKind of requested.inputKinds) {
    if (!capabilities.inputKinds.includes(inputKind)) {
      reject("INPUT_KIND_UNSUPPORTED", `The runtime does not support input kind ${inputKind}.`);
    }
  }
  if (requested.needsStructuredOutput && !capabilities.structuredOutput) {
    reject("STRUCTURED_OUTPUT_UNSUPPORTED", "The task requires structured output.");
  }
  if (requested.needsAdditionalInput && !capabilities.additionalInput) {
    reject("ADDITIONAL_INPUT_UNSUPPORTED", "The task requires additional input during a run.");
  }
  if (requested.needsNativeResume && !(capabilities.nativeResume && capabilities.nativeCheckpoint)) {
    reject("NATIVE_RESUME_UNSUPPORTED", "The task requires native checkpoint and resume support.");
  }
  if (requested.needsToolInterception && capabilities.toolInterception !== "all") {
    reject("TOOL_INTERCEPTION_REQUIRED", "The task requires interception of every tool call.");
  }
  return { allowed: reasons.length === 0, reasons };
}
