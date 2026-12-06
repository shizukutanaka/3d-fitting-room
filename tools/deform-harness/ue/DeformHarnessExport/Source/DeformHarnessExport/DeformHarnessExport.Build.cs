using UnrealBuildTool;

public class DeformHarnessExport : ModuleRules
{
	public DeformHarnessExport(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsageMode = PCHUsageMode.UseExplicitOrSharedPCHs;
		PublicDependencyModuleNames.AddRange(new[] { "Core", "CoreUObject", "Engine", "GeometryCache", "Json" });
	}
}
