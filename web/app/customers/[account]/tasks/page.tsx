import { todayInTz } from "@/lib/date";
import { customerActivities, customerTasks } from "@/lib/customers";
import { LiveData } from "@/app/portal/LiveChanges";
import { CUSTOMER_TOPICS, customerName, CustomerPageHeader, NoCustomer } from "../../CustomerFrame";
import { openCustomer } from "../../openCustomer";
import TasksAndActivities from "../TasksAndActivities";

export const dynamic = "force-dynamic";

export default async function CustomerTasksPage({ params }: { params: Promise<{ account: string }> }) {
  const opened = await openCustomer(params);
  if (opened.kind !== "open") return <NoCustomer opened={opened} />;
  const { clientId, customer, version, zone } = opened;
  const [tasks, activities] = await Promise.all([customerTasks(clientId, customer.id, zone), customerActivities(clientId, customer.id)]);
  return <>
    <LiveData topics={CUSTOMER_TOPICS} version={version} />
    <CustomerPageHeader customer={customer} title="Tasks & Activities" />
    <TasksAndActivities accountNumber={customer.accountNumber} who={`${customerName(customer)}, Account ${customer.accountNumber}`} tasks={tasks} activities={activities}
      today={todayInTz(zone)} zone={zone} placement="page" />
  </>;
}
