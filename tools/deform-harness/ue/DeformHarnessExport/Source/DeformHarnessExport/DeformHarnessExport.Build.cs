using System.Collections.Generic;
using System.IO;
using System.Text.RegularExpressions;
using UnrealBuildTool;

public class DeformHarnessExport : ModuleRules
{
	public DeformHarnessExport(ReadOnlyTargetRules Target) : base(Target)
	{
		PCHUsage = ModuleRules.PCHUsageMode.UseExplicitOrSharedPCHs;
		PublicDependencyModuleNames.AddRange(new[] { "Core", "CoreUObject", "Engine", "GeometryCache", "Json" });
		PrivateDependencyModuleNames.AddRange(new[] { "UnrealEd", "Slate", "SlateCore", "MLDeformerFramework", "MLDeformerFrameworkEditor", "NeuralMorphModel", "AssetRegistry", "Chaos", "ChaosFlesh", "ChaosFleshEngine", "DataflowEditor" });

		// SaveGeometryCache (DataflowEditor) is declared inside a namespace that differs between engine versions; read it from the header.
		string Header = Path.Combine(EngineDirectory, "Plugins", "Dataflow", "Source", "DataflowEditor", "Public", "Dataflow", "DataflowSimulationGeometryCache.h");
		string Namespace = File.Exists(Header) ? EnclosingNamespace(File.ReadAllText(Header), "SaveGeometryCache") : "";
		if (Namespace.Length > 0)
		{
			PrivateDefinitions.Add("DH_SAVEGC_NAMESPACE=" + Namespace);
		}
		System.Console.WriteLine("DeformHarnessExport: SaveGeometryCache namespace = '" + Namespace + "'");
	}

	static string EnclosingNamespace(string Text, string Symbol)
	{
		Text = Regex.Replace(Text, @"//[^\n]*|/\*.*?\*/", "", RegexOptions.Singleline);
		int End = Text.IndexOf(Symbol);
		if (End < 0)
		{
			return "";
		}
		var Stack = new List<string>();
		string Pending = null;
		for (int I = 0; I < End; ++I)
		{
			Match M = Regex.Match(Text.Substring(I, System.Math.Min(200, End - I)), @"^namespace\s+([\w:]+)\s*\{");
			if (M.Success && (I == 0 || !char.IsLetterOrDigit(Text[I - 1])))
			{
				Pending = M.Groups[1].Value;
				I += M.Length - 2;
				continue;
			}
			if (Text[I] == '{')
			{
				Stack.Add(Pending ?? "");
				Pending = null;
			}
			else if (Text[I] == '}' && Stack.Count > 0)
			{
				Stack.RemoveAt(Stack.Count - 1);
			}
		}
		var Names = Stack.FindAll(N => N.Length > 0);
		return string.Join("::", Names);
	}
}
