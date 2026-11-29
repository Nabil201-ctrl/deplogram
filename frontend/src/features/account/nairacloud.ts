import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { z } from "zod"

import { apiFetch } from "@/lib/api-client"

const connectionSchema = z.object({
  connected: z.boolean(),
  keyHint: z.string().nullable(),
  connectedAt: z.string().nullable(),
})

export type NairaCloudConnection = z.infer<typeof connectionSchema>

export const nairaCloudConnectionQuery = () =>
  queryOptions({
    queryKey: ["nairacloud", "connection"] as const,
    queryFn: () => apiFetch("/v1/deployment-targets/nairacloud", { schema: connectionSchema }),
  })

export function useNairaCloudConnection() {
  return useQuery(nairaCloudConnectionQuery())
}

export function useConnectNairaCloud() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (apiKey: string) =>
      apiFetch("/v1/deployment-targets/nairacloud", {
        method: "POST",
        json: { apiKey },
        schema: connectionSchema,
      }),
    onSuccess: (connection) => client.setQueryData(nairaCloudConnectionQuery().queryKey, connection),
  })
}

export function useDisconnectNairaCloud() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () =>
      apiFetch("/v1/deployment-targets/nairacloud", {
        method: "DELETE",
        schema: z.object({ connected: z.literal(false) }),
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: nairaCloudConnectionQuery().queryKey }),
  })
}

const planSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  cpu: z.number().nullable(),
  ramMb: z.number().nullable(),
  storageGb: z.number().nullable(),
  priceNgn: z.number().nullable(),
  currency: z.string(),
  locations: z.array(z.string()),
  osOptions: z.array(z.string()),
})
export type NairaCloudPlan = z.infer<typeof planSchema>

const sshKeySchema = z.object({
  id: z.string(),
  name: z.string(),
  fingerprint: z.string().nullable(),
  createdAt: z.string().nullable(),
})

const instanceSchema = z.object({
  id: z.string(),
  hostname: z.string(),
  status: z.string(),
  ip: z.string().nullable(),
  sshPort: z.number().nullable(),
  image: z.string().nullable(),
  plan: z.object({
    id: z.string(),
    name: z.string(),
    cpu: z.number().nullable(),
    ramMb: z.number().nullable(),
    storageGb: z.number().nullable(),
    priceNgn: z.number().nullable(),
  }).nullable(),
  region: z.string().nullable(),
  createdAt: z.string().nullable(),
})

export const nairaCloudComputeKeys = {
  plans: ["nairacloud", "plans"] as const,
  sshKeys: ["nairacloud", "ssh-keys"] as const,
  instances: ["nairacloud", "instances"] as const,
}

export function useNairaCloudPlans(enabled: boolean) {
  return useQuery({
    queryKey: nairaCloudComputeKeys.plans,
    queryFn: () => apiFetch("/v1/deployment-targets/nairacloud/plans", { schema: z.array(planSchema) }),
    enabled,
  })
}

export function useNairaCloudSshKeys(enabled: boolean) {
  return useQuery({
    queryKey: nairaCloudComputeKeys.sshKeys,
    queryFn: () => apiFetch("/v1/deployment-targets/nairacloud/ssh-keys", { schema: z.array(sshKeySchema) }),
    enabled,
  })
}

export function useNairaCloudInstances(enabled: boolean) {
  return useQuery({
    queryKey: nairaCloudComputeKeys.instances,
    queryFn: () => apiFetch("/v1/deployment-targets/nairacloud/instances", {
      schema: z.object({ items: z.array(instanceSchema) }),
    }),
    enabled,
  })
}

const createInstanceSchema = z.object({
  instance: z.object({
    id: z.string(),
    hostname: z.string().nullable(),
    status: z.string(),
    planId: z.string(),
    image: z.string(),
  }),
  next: z.object({ action: z.string(), message: z.string().nullable() }),
})

export function useCreateNairaCloudInstance() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: { planId: string; hostname?: string; image: string; region?: string; sshKeyId: string }) =>
      apiFetch("/v1/deployment-targets/nairacloud/instances", {
        method: "POST",
        json: input,
        schema: createInstanceSchema,
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: nairaCloudComputeKeys.instances }),
  })
}

const checkoutSchema = z.object({
  authorizationUrl: z.string().url(),
  reference: z.string().nullable(),
})

export function useNairaCloudCheckout() {
  return useMutation({
    mutationFn: (instanceId: string) =>
      apiFetch(`/v1/deployment-targets/nairacloud/instances/${encodeURIComponent(instanceId)}/checkout`, {
        method: "POST",
        schema: checkoutSchema,
      }),
  })
}
