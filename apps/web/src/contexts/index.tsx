import type { TypedDocumentNode } from '@graphql-typed-document-node/core'
import type { ClientError, RequestDocument, Variables } from 'graphql-request'
import { useStore } from '@nanostores/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { GraphQLClient } from 'graphql-request'
import { createContext, use, useEffect, useMemo } from 'react'
import { toast } from 'sonner'

import { DEFAULT_ENDPOINT_URL } from '~/constants'
import { isMockMode, MockGraphQLClient } from '~/mocks'
import { endpointURLAtom, tokenAtom } from '~/store'

// Define a common interface for GraphQL clients
export interface GQLClientInterface {
  request: <T, V extends Variables = Variables>(
    document: RequestDocument | TypedDocumentNode<T, V>,
    variables?: V,
  ) => Promise<T>
}

// Use an interface type to support both real and mock clients
export type GQLClient = GQLClientInterface

export const GQLClientContext = createContext<GQLClient>(null as unknown as GQLClient)

export function GQLQueryClientProvider({ client, children }: { client: GQLClient; children: React.ReactNode }) {
  return <GQLClientContext value={client}>{children}</GQLClientContext>
}

export const useGQLQueryClient = () => use(GQLClientContext)

type ColorScheme = 'dark' | 'light'
type ThemeMode = 'system' | 'light' | 'dark'

interface ColorSchemeContextValue {
  colorScheme: ColorScheme
  themeMode: ThemeMode
  setThemeMode: (mode: ThemeMode) => void
}

export const ColorSchemeContext = createContext<ColorSchemeContextValue>({
  colorScheme: 'light',
  themeMode: 'system',
  setThemeMode: () => {},
})

export const useColorScheme = () => use(ColorSchemeContext)

interface QueryProviderProps {
  children: React.ReactNode
  colorScheme: ColorScheme
  themeMode: ThemeMode
  setThemeMode: (mode: ThemeMode) => void
}

export function QueryProvider({ children, colorScheme, themeMode, setThemeMode }: QueryProviderProps) {
  const endpointURL = useStore(endpointURLAtom)
  const token = useStore(tokenAtom)

  // One cache per endpoint and token. A new identity builds a new QueryClient;
  // the effect below clears the retired one, so no stale cache survives a token
  // or endpoint change.
  //
  // The provider is deliberately NOT keyed by identity. React remounts a keyed
  // subtree from scratch when the key changes, and that subtree holds the whole
  // app: the Toaster and the Router with the current page. After login
  // (tokenAtom.set) the identity changes, so a keyed provider tore down the
  // app: the setup wizard lost its step state and jumped back to step 1, and
  // the "login succeeded" toast was unmounted before it could be seen. That is
  // the step1 <-> step2 loop.
  //
  // React Query already handles a client swap: useQuery re-subscribes to the
  // new client and refetches, so consumers do not need to be remounted.
  const identity = `${endpointURL}|${token}`
  const queryClient = useMemo(() => new QueryClient(), [identity])

  useEffect(() => () => queryClient.clear(), [queryClient])

  const gqlClient = useMemo<GQLClient>(() => {
    // Use mock client in mock mode
    if (isMockMode()) {
      return new MockGraphQLClient('mock://localhost')
    }

    const clientOptions = {
      headers: {
        authorization: `Bearer ${token}`,
      },
      responseMiddleware: (response: unknown) => {
        const error = (response as ClientError).response?.errors?.[0]

        if (error) {
          toast.error(error.message)

          if (error.message === 'access denied') {
            tokenAtom.set('')
          }
        }
      },
    }

    const client = new GraphQLClient(endpointURL, clientOptions)

    // The endpoint is persisted in localStorage, so it survives address changes
    // (e.g. a new WAN IP after a PPPoE reconnect). When the stored endpoint is
    // unreachable, fall back to the endpoint derived from the address this page
    // was loaded from and persist that, instead of leaving every query broken.
    async function request(document: RequestDocument, variables?: Variables) {
      try {
        return await client.request(document, variables)
      } catch (err) {
        if ((err as ClientError).response || endpointURL === DEFAULT_ENDPOINT_URL) {
          throw err
        }
        console.warn('[daed] endpoint unreachable; falling back to', DEFAULT_ENDPOINT_URL)
        const fallback = new GraphQLClient(DEFAULT_ENDPOINT_URL, clientOptions)
        const result = await fallback.request(document, variables)
        endpointURLAtom.set(DEFAULT_ENDPOINT_URL)
        return result
      }
    }

    return { request: request as GQLClient['request'] }
  }, [endpointURL, token])

  const colorSchemeContextValue = useMemo(
    () => ({ colorScheme, themeMode, setThemeMode }),
    [colorScheme, themeMode, setThemeMode],
  )

  return (
    <ColorSchemeContext value={colorSchemeContextValue}>
      <QueryClientProvider client={queryClient}>
        <GQLQueryClientProvider client={gqlClient}>{children}</GQLQueryClientProvider>
      </QueryClientProvider>
    </ColorSchemeContext>
  )
}
