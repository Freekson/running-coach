import { Skeleton, SkeletonRegion } from '@/components/ui/Skeleton'

export function AuthSkeleton({ signup = false }: { signup?: boolean }) {
  return (
    <main className="auth-page">
      <SkeletonRegion label={signup ? 'Checking your invitation' : 'Preparing sign in'}>
        <div className="auth-form">
          <Skeleton shape="title" />
          <Skeleton />
          {Array.from({ length: signup ? 3 : 2 }, (_, i) => (
            <div className="auth-form" key={i}>
              <Skeleton shape="short" />
              <Skeleton shape="control" />
            </div>
          ))}
          <Skeleton shape="control" />
        </div>
      </SkeletonRegion>
    </main>
  )
}
