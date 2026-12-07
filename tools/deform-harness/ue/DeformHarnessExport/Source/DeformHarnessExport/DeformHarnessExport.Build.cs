using UnrealBuildTool;

public class DeformHarnessExport : ModuleRules
{
	public DeformHarnessExport(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = ModuleRules.PCHUsageMode.UseExplicitOrSharedPCHs;
		PublicDependencyModuleNames.AddRange(new[] { "Core", "CoreUObject", "Engine", "GeometryCache", "Json" });
		PrivateDependencyModuleNames.AddRange(new[] { "UnrealEd", "Slate", "SlateCore", "MLDeformerFramework", "MLDeformerFrameworkEditor", "NeuralMorphModel", "AssetRegistry", "Chaos", "ChaosFlesh", "ChaosFleshEngine", "DataflowEditor" });
	}
}
