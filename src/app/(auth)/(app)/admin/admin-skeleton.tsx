import { Card } from '@/components/ui/Card'
import { Skeleton, SkeletonFields, SkeletonRegion } from '@/components/ui/Skeleton'
import styles from './admin-management.module.scss'

export function AdminSkeleton() {
  return (
    <SkeletonRegion as="main" label="Loading administration" className={styles.page}>
      <Skeleton shape="title" />
      <Card className={styles.section}>
        <Skeleton shape="value" />
        <SkeletonFields count={1} />
        <Skeleton shape="control" />
      </Card>
      {[5, 3].map((columns) => (
        <Card key={columns} className={styles.section}>
          <Skeleton shape="value" />
          {columns === 5 && (
            <div className={styles.filters}>
              {[1, 2, 3].map((i) => (
                <Skeleton shape="action" key={i} />
              ))}
            </div>
          )}
          <div
            className={`${styles.tableRegion} ${columns === 5 ? styles.invitationTableRegion : styles.userTableRegion}`}
          >
            <table
              className={`${styles.dataTable} ${styles.skeletonTable} ${columns === 5 ? styles.invitationTable : styles.userTable}`}
            >
              <thead>
                <tr>
                  {Array.from({ length: columns }, (_, i) => (
                    <th key={i}>
                      <Skeleton shape="short" />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {Array.from({ length: 5 }, (_, row) => (
                  <tr key={row}>
                    {Array.from({ length: columns }, (_, column) => (
                      <td key={column}>
                        <Skeleton />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className={styles.pager}>
            <Skeleton shape="short" />
            <Skeleton shape="action" />
          </div>
        </Card>
      ))}
    </SkeletonRegion>
  )
}
