import { keepPreviousData, queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { z } from "zod"

import { apiFetch } from "@/lib/api-client"
import { notify } from "@/components/feedback"

const instanceSchema = z.object({
  id: z.string().optional(),
  _id: z.string().optional(),
  deplogramResourceId: z.string().optional(),
  hostname: z.string().optional().nullable(),
  image: z.string().optional().nullable(),
  status: z.string().default("unknown"),
  ip: z.string().optional().nullable(),
  region: z.string().optional().nullable(),
  plan: z
    .object({
      name: z.string().optional(),
      slug: z.string().optional(),
      cpu: z.number().optional(),
      ramMb: z.number().optional(),
      storageGb: z.number().optional(),
      priceNgn: z.number().optional(),
    })
    .passthrough()
    .nullable()
    .optional(),
  usage: z
    .object({
      cpu: z.number().optional(),
      ram: z.number().optional(),
      disk: z.number().optional(),
      bandwidth: z.number().optional(),
    })
    .passthrough()
    .optional(),
  createdAt: z.string().optional().nullable(),
}).passthrough().transform((inst) => ({
  ...inst,
  // Workspace instance routes (/v1/infrastructure/instances/:id) are keyed by deplogramResourceId.
  id: inst.deplogramResourceId ?? inst.id ?? inst._id ?? "",
}))
export type Instance = z.infer<typeof instanceSchema>

const planSchema = z.object({
  _id: z.string(),
  name: z.string(),
  slug: z.string(),
  description: z.string().optional().nullable(),
  cpu: z.number(),
  ramMb: z.number(),
  storageGb: z.number(),
  priceNgn: z.number(),
}).passthrough()
export type Plan = z.infer<typeof planSchema>

const listSchema = z.object({
  items: z.array(instanceSchema),
  meta: z.object({
    page: z.number(),
    limit: z.number(),
    total: z.number(),
  }).passthrough().optional(),
})
export type InstanceList = z.infer<typeof listSchema>

const actionSchema = z.unknown()

export const instanceKeys = {
  all: ["instances"] as const,
  list: () => [...instanceKeys.all, "list"] as const,
  detail: (id: string) => [...instanceKeys.all, "detail", id] as const,
  plans: () => [...instanceKeys.all, "plans"] as const,
}

export const instancesQuery = () =>
  queryOptions({
    queryKey: instanceKeys.list(),
    queryFn: () => apiFetch("/v1/infrastructure/instances", { schema: listSchema }),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  })

export function useInstances() {
  return useQuery(instancesQuery())
}

export const instanceQuery = (id: string) =>
  queryOptions({
    queryKey: instanceKeys.detail(id),
    queryFn: () => apiFetch(`/v1/infrastructure/instances/${encodeURIComponent(id)}`, { schema: instanceSchema }),
    refetchInterval: 30_000,
  })

export function useInstance(id: string) {
  return useQuery(instanceQuery(id))
}

export const plansQuery = () =>
  queryOptions({
    queryKey: instanceKeys.plans(),
    queryFn: () => apiFetch("/v1/infrastructure/instances/plans", { schema: z.array(planSchema) }),
    refetchInterval: 300_000,
  })

export function useInstancePlans() {
  return useQuery(plansQuery())
}

export function useInstanceStart() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/v1/infrastructure/instances/${encodeURIComponent(id)}/actions`, {
        method: "POST",
        json: { action: "start" },
        schema: actionSchema,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: instanceKeys.all })
      notify.success("Instance starting")
    },
  })
}

export function useInstanceStop() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/v1/infrastructure/instances/${encodeURIComponent(id)}/actions`, {
        method: "POST",
        json: { action: "stop" },
        schema: actionSchema,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: instanceKeys.all })
      notify.success("Instance stopping")
    },
  })
}

export function useInstanceRestart() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/v1/infrastructure/instances/${encodeURIComponent(id)}/actions`, {
        method: "POST",
        json: { action: "restart" },
        schema: actionSchema,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: instanceKeys.all })
      notify.success("Instance restarting")
    },
  })
}

export function useDeleteInstance() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/v1/infrastructure/instances/${encodeURIComponent(id)}`, {
        method: "DELETE",
        schema: z.unknown(),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: instanceKeys.all })
      notify.success("Instance deletion queued")
    },
  })
}

export function useCreateInstance() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (vars: {
      planId: string
      image: string
      hostname?: string
      rootPassword?: string
    }) =>
      apiFetch("/v1/infrastructure/instances", {
        method: "POST",
        json: {
          planId: vars.planId,
          image: vars.image,
          imageType: "os",
          ...(vars.hostname ? { hostname: vars.hostname } : {}),
          ...(vars.rootPassword ? { rootPassword: vars.rootPassword } : {}),
        },
        schema: z.any(),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: instanceKeys.list() })
      notify.success("Instance provisioning queued")
    },
  })
}
