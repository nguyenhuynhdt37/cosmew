import type {Provider} from '@cosmew/contracts';
import {fail, isRecord, loopback} from './types';

const ALLOWED_AWS_FIELDS = new Set(['region', 'profile']);
const ALLOWED_VERTEX_FIELDS = new Set(['project_id', 'location', 'credential_file']);
const ALLOWED_AZURE_FIELDS = new Set(['api_version', 'api_mode', 'use_deployment_based_urls']);
const AWS_REGION_RE = /^[a-z]{2}(?:-[a-z]+)+-\d$/;
const AWS_PROFILE_RE = /^[A-Za-z0-9._-]{1,100}$/;
const GCP_PROJECT_RE = /^[a-z0-9][a-z0-9.:-]{2,99}$/;
const GCP_LOCATION_RE = /^(?:global|[a-z]{2,12}-[a-z0-9-]{2,20})$/;
const AZURE_API_VERSION_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}(?:-[a-z0-9-]+)?$/;
const DEFAULT_AZURE_API_VERSION = '2025-04-01-preview';

/** Base URL HTTP(S) công khai không chứa thông tin xác thực; HTTP thường chỉ dùng cho loopback. Giữ nguyên tiền tố đường dẫn. */
export function validateBaseURL(value: unknown, field = 'base_url'): string {
  if (typeof value !== 'string' || !value) return fail(`${field} is required`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return fail(`${field} is not a URL`);
  }
  if (url.username || url.password) return fail(`${field} must not contain credentials`, true);
  if (/[?#]/.test(url.href)) return fail(`${field} must not contain a query or fragment (use query_params)`, true);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback(url.hostname)))
    return fail(`${field} must use https (http only for localhost)`, true);
  return url.href.replace(/\/$/, '');
}

export function parseAwsConfig(raw: Record<string, unknown>, protocol: Provider['protocol']): Provider['aws'] {
  if (raw.aws === undefined) return undefined;
  if (protocol !== 'bedrock') return fail('aws settings are only supported with wire_api = "bedrock"');
  if (!isRecord(raw.aws)) return fail('aws must be a table');
  const awsRaw = raw.aws;
  for (const key of Object.keys(awsRaw)) if (!ALLOWED_AWS_FIELDS.has(key)) return fail(`aws.${key} is not supported`);
  if (typeof awsRaw.region !== 'string' || !AWS_REGION_RE.test(awsRaw.region))
    return fail('aws.region must be a valid AWS region (e.g. us-east-1)');
  if (awsRaw.profile !== undefined && (typeof awsRaw.profile !== 'string' || !AWS_PROFILE_RE.test(awsRaw.profile)))
    return fail('aws.profile must be a valid profile name');
  return {region: awsRaw.region, ...(typeof awsRaw.profile === 'string' ? {profile: awsRaw.profile} : {})};
}

export function parseVertexConfig(raw: Record<string, unknown>, protocol: Provider['protocol']): Provider['vertex'] {
  const hasVertexFields =
    raw.vertex !== undefined ||
    raw.project_id !== undefined ||
    raw.location !== undefined ||
    raw.credential_file !== undefined;
  if (!hasVertexFields) return undefined;
  if (protocol !== 'vertex' && protocol !== 'vertex-anthropic')
    return fail(
      'project_id, location, credential_file and vertex settings require wire_api = "vertex" or "vertex-anthropic"',
    );
  const vt = raw.vertex === undefined ? {} : isRecord(raw.vertex) ? raw.vertex : fail('vertex must be a table');
  for (const key of Object.keys(vt)) if (!ALLOWED_VERTEX_FIELDS.has(key)) return fail(`vertex.${key} is not supported`);
  const projectId = raw.project_id ?? vt.project_id;
  const location = raw.location ?? vt.location;
  const credentialFile = raw.credential_file ?? vt.credential_file;
  if (raw.project_id !== undefined && vt.project_id !== undefined)
    return fail('specify project_id either at top level or in [vertex], not both');
  if (raw.location !== undefined && vt.location !== undefined)
    return fail('specify location either at top level or in [vertex], not both');
  if (raw.credential_file !== undefined && vt.credential_file !== undefined)
    return fail('specify credential_file either at top level or in [vertex], not both');
  if (typeof projectId !== 'string' || !GCP_PROJECT_RE.test(projectId))
    return fail('project_id must be a valid Google Cloud project id');
  if (typeof location !== 'string' || !GCP_LOCATION_RE.test(location))
    return fail('location must be "global" or a valid Google Cloud region (e.g. us-central1)');
  let validCredentialFile: string | undefined;
  if (credentialFile !== undefined) {
    if (
      typeof credentialFile !== 'string' ||
      !credentialFile.trim() ||
      credentialFile.length > 1024 ||
      /[\x00-\x1f\x7f]/.test(credentialFile)
    )
      return fail('credential_file must be a valid file path');
    const absolute =
      credentialFile.startsWith('/') || credentialFile.startsWith('~/') || /^[A-Za-z]:[\\/]/.test(credentialFile);
    if (!absolute || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(credentialFile))
      return fail('credential_file must be an absolute path (or ~/...) without parent traversal');
    validCredentialFile = credentialFile;
  }
  return {
    projectId,
    location,
    ...(validCredentialFile ? {credentialFile: validCredentialFile} : {}),
  };
}

export function resolveProviderBaseURL(
  raw: Record<string, unknown>,
  protocol: Provider['protocol'],
  aws: Provider['aws'],
  vertex: Provider['vertex'],
): {baseURL: string; aws: Provider['aws']} {
  let baseURL: string;
  if (raw.base_url !== undefined) {
    baseURL = validateBaseURL(raw.base_url);
  } else if (protocol === 'bedrock' && aws?.region) {
    baseURL = `https://bedrock-runtime.${aws.region}.amazonaws.com`;
  } else if ((protocol === 'vertex' || protocol === 'vertex-anthropic') && vertex) {
    const host =
      vertex.location === 'global' ? 'aiplatform.googleapis.com' : `${vertex.location}-aiplatform.googleapis.com`;
    const publisher = protocol === 'vertex-anthropic' ? 'anthropic' : 'google';
    baseURL = `https://${host}/v1/projects/${vertex.projectId}/locations/${vertex.location}/publishers/${publisher}`;
  } else {
    baseURL = fail('base_url is required (or specify aws.region for bedrock / project_id + location for vertex)');
  }

  let resolvedAws = aws;
  if (protocol === 'bedrock' && !resolvedAws) {
    const match = /^bedrock-runtime\.([a-z]{2}(?:-[a-z]+)+-\d)\.amazonaws\.com(?:\.cn)?$/i.exec(
      new URL(baseURL).hostname,
    );
    if (match?.[1]) resolvedAws = {region: match[1].toLowerCase()};
  }
  return {baseURL, aws: resolvedAws};
}

export function parseAzureConfig(
  raw: Record<string, unknown>,
  protocol: Provider['protocol'],
  baseURL: string,
): Provider['azure'] {
  if (raw.azure === undefined && raw.api_version === undefined && protocol !== 'azure') return undefined;
  if (protocol !== 'azure') return fail('azure and api_version settings are only supported with wire_api = "azure"');
  const az = raw.azure === undefined ? {} : isRecord(raw.azure) ? raw.azure : fail('azure must be a table');
  for (const key of Object.keys(az)) if (!ALLOWED_AZURE_FIELDS.has(key)) return fail(`azure.${key} is not supported`);
  if (raw.api_version !== undefined && az.api_version !== undefined)
    return fail('specify api_version either at top level or in [azure], not both');
  const apiVersion = raw.api_version ?? az.api_version;
  if (apiVersion !== undefined && (typeof apiVersion !== 'string' || !AZURE_API_VERSION_RE.test(apiVersion)))
    return fail('azure.api_version must match YYYY-MM-DD (optional suffix, e.g. 2025-04-01-preview)');
  const apiMode = az.api_mode;
  if (apiMode !== undefined && apiMode !== 'chat' && apiMode !== 'responses')
    return fail('azure.api_mode must be "chat" or "responses"');
  if (az.use_deployment_based_urls !== undefined && typeof az.use_deployment_based_urls !== 'boolean')
    return fail('azure.use_deployment_based_urls must be true or false');
  const isV1Endpoint = /\/openai\/v1$/i.test(new URL(baseURL).pathname.replace(/\/$/, ''));
  const useDeploymentBasedUrls: boolean =
    typeof az.use_deployment_based_urls === 'boolean' ? az.use_deployment_based_urls : !isV1Endpoint;
  const resolvedMode: 'chat' | 'responses' =
    apiMode === 'chat' || apiMode === 'responses' ? apiMode : useDeploymentBasedUrls ? 'chat' : 'responses';
  const resolvedVersion =
    typeof apiVersion === 'string' ? apiVersion : useDeploymentBasedUrls ? DEFAULT_AZURE_API_VERSION : undefined;
  return {
    ...(resolvedVersion ? {apiVersion: resolvedVersion} : {}),
    apiMode: resolvedMode,
    useDeploymentBasedUrls,
  };
}
