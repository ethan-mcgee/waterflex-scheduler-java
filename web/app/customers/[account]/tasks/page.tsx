import { todayInTz } from "@/lib/date";
import { customerActivities, customerTasks } from "@/lib/customers";
import CustomerLive from "@/app/customers/CustomerLive";
import { CUSTOMER_TOPICS, customerName, CustomerPageHeader, NoCustomer } from "../../CustomerFrame";
import { openCustomer } from "../../openCustomer";
import TasksAndActivities, { TaskActions } from "../TasksAndActivities";

export const dynamic = "force-dynamic";

export default async function CustomerTasksPage({ params }: { params: Promise<{ account: string }> }) {
  const opened = await openCustomer(params);
  if (opened.kind !== "open") return <NoCustomer opened={opened} />;
  const { clientId, customer, version, zone } = opened;
  const [tasks, activities] = await Promise.all([customerTasks(clientId, customer.id, zone), customerActivities(clientId, customer.id)]);
  const page = { accountNumber: customer.accountNumber, who: `${customerName(customer)}, Account ${customer.accountNumber}`, today: todayInTz(zone), zone };
  return <>
    <CustomerLive topics={CUSTOMER_TOPICS} version={version} />
    <CustomerPageHeader customer={customer} title="Tasks & Activities" actions={<TaskActions {...page} />} />
    <TasksAndActivities {...page} tasks={tasks} activities={activities} placement="page" />
  </>;
}
