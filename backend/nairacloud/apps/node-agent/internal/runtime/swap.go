package runtime

// InstanceSwapBudgetMb is the swap allowance each instance gets on top of
// sold RAM. Onboarding puts a 2 GiB swapfile on the node; without a matching
// cgroup budget (memory.swap.max=0) guests OOM at the RAM cap.
const InstanceSwapBudgetMb = 2048

// MemorySwapLimitMb is Docker's --memory-swap value: memory + swap budget.
// Docker treats this as the total of RAM+swap, while cgroup v2 memory.swap.max
// is the swap-only figure (InstanceSwapBudgetMb).
func MemorySwapLimitMb(ramMb int) int {
	if ramMb < 0 {
		ramMb = 0
	}
	return ramMb + InstanceSwapBudgetMb
}

func swapBudgetBytes() int64 {
	return int64(InstanceSwapBudgetMb) * 1024 * 1024
}
