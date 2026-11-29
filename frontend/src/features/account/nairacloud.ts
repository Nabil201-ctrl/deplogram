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
