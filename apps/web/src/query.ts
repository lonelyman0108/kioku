import { QueryClient } from '@tanstack/vue-query'

import { retryable } from './api/client'

// 当前登录账号的缓存键；为 null 表示未登录
export const ME_KEY = ['me'] as const

// 全局只有一个 QueryClient：路由守卫和页面共用同一份「当前账号」缓存
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // 确定的结果（401、403、404、契约对不上）重试没有意义，规则见 retryable
      retry: (count, error) => retryable(error) && count < 2,
      staleTime: 10_000,
    },
  },
})

// 一样读取的状态，ReadFailureNote 按它写错误、给重试、转圈，有没有读到过内容看 data。
// TanStack Query 的返回值就是这个形状；不是查询的读取（记忆目录的根节点）、几样查询合起来的一组，也照这个形状给
export interface ReadState {
  data: { readonly value: unknown }
  error: { readonly value: unknown }
  isFetching: { readonly value: boolean }
  refetch: () => unknown
}
